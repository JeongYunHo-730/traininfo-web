'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const Busboy = require('busboy');
const ExcelJS = require('exceljs');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const KORAIL_ENDPOINT = 'https://www.korail.com/classes/com.korail.mobile.trainsInfo.TrainSchedule';
const FORMATION_PLANS_PATH = path.join(PUBLIC_DIR, 'formation-plans.json');
const FORMATION_PLANS = JSON.parse(fs.readFileSync(FORMATION_PLANS_PATH, 'utf8'));
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
const SUPABASE_TABLE = process.env.SUPABASE_TABLE || 'formation_plans';

const TRAIN_TYPES = {
  '00': 'KTX', '01': '새마을호', '02': '무궁화호', '03': '통근열차',
  '04': '누리로', '05': '혼합열차', '06': '소화물', '07': 'KTX-산천',
  '08': 'ITX-새마을', '09': 'ITX-청춘', '10': 'KTX-산천', '11': '건설새마을호',
  '12': '건설무궁화호', '14': '건설비둘기호', '15': 'ITX-청춘', '17': 'SRT',
  '18': 'ITX-마음', '19': 'KTX-청룡', '21': '화물열차', '22': '근거리',
  '31': '건설화물열차', '41': '공사', '42': '단행', '43': '시운전'
};

const PLAN_TYPE_NAMES = { ktx: 'KTX', eum: 'KTX-이음' };
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(payload));
}

function storageConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
}

async function supabaseRequest(resource, options = {}) {
  if (!storageConfigured()) {
    throw new Error('저장소 설정이 필요합니다. Render에 SUPABASE_URL과 SUPABASE_SERVICE_ROLE_KEY를 등록해 주세요.');
  }
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${resource}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    signal: options.signal || AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!response.ok) {
    const detail = typeof data === 'string' ? data : JSON.stringify(data);
    throw new Error(`저장소 요청 실패 (HTTP ${response.status}): ${String(detail).slice(0, 350)}`);
  }
  return data;
}

function cleanString(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim();
}

function normalizeHeader(value) {
  return cleanString(value).toLowerCase().replace(/[\s\r\n_()（）.·\-]/g, '');
}

function cellText(row, index) {
  return index >= 0 ? cleanString(row[index]) : '';
}

// ExcelJS cells may contain null values, rich text, hyperlinks, formulas, or dates.
// Do not read cell.text directly: some empty/merged cells can throw
// "Cannot read properties of null (reading 'toString')" in ExcelJS.
function excelValueToText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return cleanString(value);
  }
  if (Array.isArray(value.richText)) {
    return cleanString(value.richText.map((part) => part && part.text != null ? String(part.text) : '').join(''));
  }
  if (Object.prototype.hasOwnProperty.call(value, 'text')) {
    return cleanString(value.text);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'result')) {
    return excelValueToText(value.result);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'error')) {
    return cleanString(value.error);
  }
  // Formula cells without a cached result and unsupported objects are blank
  // for the fields used by the formation-plan parser.
  return '';
}

function excelCellToText(cell) {
  return excelValueToText(cell ? cell.value : null);
}

function setNumbersFromCell(value) {
  const text = cleanString(value);
  if (!text) return [];
  const found = [];
  const tokenPattern = /(?:^|[\s→,;/])([0-9]{1,4})(?:\s*편성)?(?=$|[\s→,;/])/g;
  let match;
  while ((match = tokenPattern.exec(text)) !== null) {
    const number = match[1].replace(/^0+(?=\d)/, '');
    if (number && !found.includes(number)) found.push(number);
  }
  const eumTokenPattern = /이음\s*(\d{1,4})/g;
  while ((match = eumTokenPattern.exec(text)) !== null) {
    const number = match[1].replace(/^0+(?=\d)/, '');
    if (number && !found.includes(number)) found.push(number);
  }
  if (!found.length && /^\d{1,4}$/.test(text)) found.push(text.replace(/^0+(?=\d)/, ''));
  return found;
}

function extractTrainNumbers(routeText) {
  const primary = new Set();
  const secondary = new Set();
  const route = cleanString(routeText).replace(/[A-Za-z]+\d+/g, '').replace(/이음\s*\d+/g, '');
  let depth = 0;
  let index = 0;
  while (index < route.length) {
    const char = route[index];
    if (char === '(' || char === '（') { depth += 1; index += 1; continue; }
    if (char === ')' || char === '）') { depth = Math.max(0, depth - 1); index += 1; continue; }
    if (/\d/.test(char)) {
      let end = index + 1;
      while (end < route.length && /\d/.test(route[end])) end += 1;
      const token = route.slice(index, end).replace(/^0+(?=\d)/, '');
      if (token) (depth > 0 ? secondary : primary).add(token);
      index = end;
      continue;
    }
    index += 1;
  }
  return { primaryTrainNos: [...primary], secondaryTrainNos: [...secondary] };
}

function validateIsoDate(value) {
  const date = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

async function parseWorkbook(buffer, planType, planDate, sourceFile, titleOverride = '') {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  if (!workbook.worksheets.length) throw new Error('엑셀 파일에 읽을 수 있는 시트가 없습니다.');
  const weekdayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const weekdayName = weekdayNames[new Date(`${planDate}T00:00:00Z`).getUTCDay()];
  const weekdayAliases = { '일': ['일', '일요일', 'sun', 'sunday'], '월': ['월', '월요일', 'mon', 'monday'], '화': ['화', '화요일', 'tue', 'tuesday'], '수': ['수', '수요일', 'wed', 'wednesday'], '목': ['목', '목요일', 'thu', 'thursday'], '금': ['금', '금요일', 'fri', 'friday'], '토': ['토', '토요일', 'sat', 'saturday'] };
  const allWeekdayNames = Object.values(weekdayAliases).flat();
  const hasWeekdaySheets = workbook.worksheets.some((sheet) => allWeekdayNames.includes(cleanString(sheet.name).toLowerCase()));
  const matchingSheet = workbook.worksheets.find((sheet) => weekdayAliases[weekdayName].includes(cleanString(sheet.name).toLowerCase()));
  if (hasWeekdaySheets && !matchingSheet) {
    throw new Error(`선택한 날짜는 ${weekdayName}요일이지만 엑셀에 해당 요일 시트가 없습니다.`);
  }
  const worksheet = matchingSheet || workbook.worksheets[0];
  const matrix = [];
  worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const columnCount = Math.max(Number(worksheet.columnCount) || 0, Number(row.cellCount) || 0);
    matrix[rowNumber - 1] = Array.from(
      { length: columnCount },
      (_, index) => excelCellToText(row.getCell(index + 1))
    );
  });
  if (!matrix.length) throw new Error('엑셀 시트에 데이터가 없습니다.');

  const formationAliases = ['편성', '편성번호', '차량편성', '차량편성번호', '차량번호', '열차편성', '편성no', '편성정보'];
  const diaAliases = ['dia', '다이아', '운용dia'];
  const routeAliases = ['행로', '운행행로', '운행열차', '열차번호', '운행번호', '열차운행번호', '운행구간', '운행열번'];
  const originAliases = ['출발역', '시발역', '기점', '출고역'];
  const destinationAliases = ['도착역', '종착역', '종점', '입고역'];
  const sectionAliases = ['기지', '소속기지', '출고기지', '차량기지'];
  const aliasIndex = (headers, aliases) => headers.findIndex((header) => aliases.some((alias) => header === alias || (alias.length >= 3 && header.startsWith(alias))));

  let chosen = null;
  const scanLimit = Math.min(matrix.length, 45);
  for (let rowIndex = 0; rowIndex < scanLimit; rowIndex += 1) {
    const headers = (matrix[rowIndex] || []).map(normalizeHeader);
    const formationCol = aliasIndex(headers, formationAliases);
    if (formationCol < 0) continue;
    const diaCol = aliasIndex(headers, diaAliases);
    const originCol = aliasIndex(headers, originAliases);
    const destinationCol = aliasIndex(headers, destinationAliases);
    const sectionCol = aliasIndex(headers, sectionAliases);
    const routeCols = [];
    headers.forEach((header, col) => {
      if (routeAliases.some((alias) => header === alias || (alias.length >= 3 && header.startsWith(alias)))) routeCols.push(col);
    });
    const score = 5 + (diaCol >= 0 ? 2 : 0) + (routeCols.length ? 4 : 0) + (originCol >= 0 ? 1 : 0) + (destinationCol >= 0 ? 1 : 0);
    if (!chosen || score > chosen.score) {
      chosen = { rowIndex, formationCol, diaCol, originCol, destinationCol, sectionCol, routeCols, score };
    }
  }

  if (!chosen) {
    throw new Error('엑셀에서 편성/편성번호 열을 찾지 못했습니다. 선택 날짜의 요일 시트 또는 첫 번째 시트에 "편성", "편성번호" 또는 "차량번호" 열이 있는지 확인해 주세요.');
  }
  if (!chosen.routeCols.length) {
    throw new Error('편성 열은 찾았지만 행로/열차번호 열을 찾지 못했습니다. 열 제목을 행로, 운행열차, 열차번호 중 하나로 표시해 주세요.');
  }

  const rows = [];
  for (let rowIndex = chosen.rowIndex + 1; rowIndex < matrix.length; rowIndex += 1) {
    const row = matrix[rowIndex] || [];
    const formation = cellText(row, chosen.formationCol);
    const route = chosen.routeCols.map((col) => cellText(row, col)).filter(Boolean).join(' → ');
    const dia = cellText(row, chosen.diaCol);
    if (!formation && !route && !dia) continue;
    if (!formation && !route) continue;

    const trainNumbers = extractTrainNumbers(route);
    const formationNumbers = setNumbersFromCell(formation);
    rows.push({
      dia,
      formation,
      formationNumber: /^\d{1,4}$/.test(formation) ? formation : (formationNumbers.length === 1 ? formationNumbers[0] : ''),
      formationNumbers,
      origin: cellText(row, chosen.originCol),
      destination: cellText(row, chosen.destinationCol),
      route,
      section: cellText(row, chosen.sectionCol) || (planType === 'ktx' ? 'KTX 편성운용계획' : 'KTX-이음 차량편성표'),
      sourceRow: rowIndex + 1,
      primaryTrainNos: trainNumbers.primaryTrainNos,
      secondaryTrainNos: trainNumbers.secondaryTrainNos
    });
  }

  if (!rows.length) throw new Error('편성표에서 데이터 행을 찾지 못했습니다. 헤더 바로 아래에 편성 정보가 있는지 확인해 주세요.');
  const title = cleanString(titleOverride) || `${PLAN_TYPE_NAMES[planType]} 편성표`;
  return { planType, date: planDate, title, sourceFile, sourceSheet: worksheet.name, rows };
}

function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    let parser;
    try {
      parser = Busboy({
        headers: req.headers,
        limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 10 }
      });
    } catch (error) {
      reject(new Error('업로드 요청 형식을 읽을 수 없습니다.'));
      return;
    }
    const fields = {};
    let file = null;
    let uploadError = null;
    parser.on('field', (name, value) => { fields[name] = value; });
    parser.on('file', (fieldName, stream, info) => {
      if (fieldName !== 'file') { stream.resume(); return; }
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('limit', () => { uploadError = new Error('파일 용량은 12MB 이하만 업로드할 수 있습니다.'); });
      stream.on('end', () => {
        file = { buffer: Buffer.concat(chunks), filename: path.basename(info.filename || 'formation.xlsx'), mimeType: info.mimeType };
      });
    });
    parser.on('error', reject);
    parser.on('finish', () => {
      if (uploadError) return reject(uploadError);
      if (!file || !file.buffer.length) return reject(new Error('업로드할 엑셀 파일을 선택해 주세요.'));
      resolve({ fields, file });
    });
    req.pipe(parser);
  });
}

function legacyPlansForDate(date) {
  return FORMATION_PLANS
    .filter((plan) => plan.date === date)
    .map((plan) => ({ ...plan, planType: 'ktx' }));
}

async function loadPlansForDate(date, planType = '') {
  const fallbackPlans = legacyPlansForDate(date);
  if (!storageConfigured()) return fallbackPlans.filter((plan) => !planType || plan.planType === planType);
  try {
    const query = new URLSearchParams({ select: 'id,plan_type,plan_date,title,source_file,row_count,rows,uploaded_at', plan_date: `eq.${date}` });
    if (planType) query.set('plan_type', `eq.${planType}`);
    const stored = await supabaseRequest(`${SUPABASE_TABLE}?${query.toString()}`);
    const storedPlans = (Array.isArray(stored) ? stored : []).map((plan) => ({
      date: plan.plan_date,
      title: plan.title,
      sourceFile: plan.source_file,
      rows: Array.isArray(plan.rows) ? plan.rows : [],
      planType: plan.plan_type
    }));
    const storedTypes = new Set(storedPlans.map((plan) => plan.planType));
    const merged = [...storedPlans, ...fallbackPlans.filter((plan) => !storedTypes.has(plan.planType))];
    return merged.filter((plan) => !planType || plan.planType === planType);
  } catch (error) {
    console.error('편성표 저장소 조회 오류:', error.message);
    return fallbackPlans.filter((plan) => !planType || plan.planType === planType);
  }
}

function normalizedPlanRow(row) {
  const formation = cleanString(row.formation || row.formationNumber);
  const formationNumbers = Array.isArray(row.formationNumbers) && row.formationNumbers.length
    ? row.formationNumbers.map(String)
    : setNumbersFromCell(formation);
  return {
    ...row,
    formation,
    formationNumber: cleanString(row.formationNumber),
    formationNumbers,
    primaryTrainNos: Array.isArray(row.primaryTrainNos) ? row.primaryTrainNos.map(String) : [],
    secondaryTrainNos: Array.isArray(row.secondaryTrainNos) ? row.secondaryTrainNos.map(String) : []
  };
}

async function getFormationInfo(trainNo, date) {
  const plans = await loadPlansForDate(date);
  if (!plans.length) {
    return { status: 'unregistered', date, message: '이 날짜에 등록된 편성표가 없습니다.' };
  }
  const groups = [];
  for (const plan of plans) {
    const rows = (plan.rows || []).map(normalizedPlanRow);
    const directMatches = rows.filter((row) => row.primaryTrainNos.includes(trainNo));
    const linkedMatches = rows.filter((row) => row.secondaryTrainNos.includes(trainNo) && !row.primaryTrainNos.includes(trainNo));
    const selected = directMatches.length ? directMatches : linkedMatches;
    if (!selected.length) continue;
    groups.push({
      planType: plan.planType || 'ktx',
      planTypeName: PLAN_TYPE_NAMES[plan.planType || 'ktx'] || '편성표',
      planTitle: plan.title,
      matchType: directMatches.length ? 'direct' : 'parenthetical',
      matches: selected.map((row) => ({ ...row }))
    });
  }
  if (!groups.length) return { status: 'not-found', date, message: '등록된 편성표에서 해당 열차번호를 찾지 못했습니다.' };
  return {
    status: groups.some((group) => group.matchType === 'direct') ? 'matched' : 'linked',
    date,
    groups
  };
}

async function getFormationSearchResults(formation, date, planType) {
  const plans = await loadPlansForDate(date, planType);
  if (!plans.length) return { status: 'unregistered', date, formation, planType, matches: [] };
  const matches = [];
  for (const plan of plans) {
    for (const rawRow of plan.rows || []) {
      const row = normalizedPlanRow(rawRow);
      if (!row.formationNumbers.includes(formation)) continue;
      matches.push({
        planType: plan.planType || planType || 'ktx',
        planTypeName: PLAN_TYPE_NAMES[plan.planType || planType || 'ktx'] || '편성표',
        planTitle: plan.title,
        date,
        ...row
      });
    }
  }
  return { status: matches.length ? 'matched' : 'not-found', date, formation, planType, matches };
}

function formatTime(rawValue) {
  const value = String(rawValue ?? '').trim();
  if (!value || value === '999999') return '-';
  if (!/^\d{4,6}$/.test(value)) return '-';
  return `${value.slice(0, 2)}:${value.slice(2, 4)}`;
}

function toDelay(rawValue) {
  const value = Number.parseInt(String(rawValue ?? '').trim(), 10);
  return Number.isFinite(value) ? value : null;
}

async function handleSearch(req, res, requestUrl) {
  const trainNo = (requestUrl.searchParams.get('trainNo') || '').trim();
  const date = (requestUrl.searchParams.get('date') || '').trim();
  if (!/^\d{1,6}$/.test(trainNo)) return sendJson(res, 400, { error: '열차 번호를 숫자로 입력해 주세요.' });
  if (!/^\d{8}$/.test(date) || !validateIsoDate(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`)) {
    return sendJson(res, 400, { error: '조회 날짜 형식이 올바르지 않습니다.' });
  }

  const upstreamUrl = new URL(KORAIL_ENDPOINT);
  upstreamUrl.search = new URLSearchParams({
    txtRunDt: date, txtTrnNo: trainNo, txtTrnGpCd: '101', Device: 'BH', Version: '999999999'
  }).toString();
  let data;
  try {
    const upstreamResponse = await fetch(upstreamUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json, text/plain, */*', Referer: 'https://www.korail.com/' },
      signal: AbortSignal.timeout(15000)
    });
    if (!upstreamResponse.ok) return sendJson(res, 502, { error: `코레일 서버가 요청을 처리하지 않았습니다. (HTTP ${upstreamResponse.status})` });
    data = await upstreamResponse.json();
  } catch (error) {
    const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return sendJson(res, 502, { error: timedOut ? '코레일 서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.' : '코레일 서버에 연결하거나 응답을 읽지 못했습니다. 서버 주소 또는 응답 형식이 변경되었을 수 있습니다.' });
  }
  if (!data || typeof data !== 'object') return sendJson(res, 502, { error: '코레일 서버에서 예상하지 못한 응답을 받았습니다.' });
  const result = String(data.strResult ?? '');
  const message = String(data.h_msg_txt ?? '');
  if (result === 'FAIL' && message && message !== '필수입력항목에러') return sendJson(res, 404, { error: message });
  const rawStops = data.time_infos && data.time_infos.time_info;
  if (!Array.isArray(rawStops)) return sendJson(res, 404, { error: message || '해당 열차의 운행 정보를 찾지 못했습니다.' });

  const trainTypeCode = String(data.h_trn_clsf_cd ?? '');
  const stops = rawStops.map((stop) => ({
    station: String(stop.h_stop_rs_stn_nm ?? ''),
    arrival: formatTime(stop.h_arv_tm),
    departure: formatTime(stop.h_dpt_tm),
    delayMinutes: toDelay(stop.h_act_arv_dlay_tnum)
  }));
  const isoDate = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  return sendJson(res, 200, {
    trainNo, date, trainType: TRAIN_TYPES[trainTypeCode] || '열차',
    formation: await getFormationInfo(trainNo, isoDate), stops
  });
}

async function handleFormationSearch(req, res, requestUrl) {
  const formation = (requestUrl.searchParams.get('formation') || '').trim().replace(/^0+(?=\d)/, '');
  const date = (requestUrl.searchParams.get('date') || '').trim();
  const planType = (requestUrl.searchParams.get('planType') || 'ktx').trim();
  if (!/^\d{1,4}$/.test(formation)) return sendJson(res, 400, { error: '편성번호를 숫자로 입력해 주세요.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !validateIsoDate(date)) return sendJson(res, 400, { error: '조회 날짜를 올바르게 선택해 주세요.' });
  if (!['ktx', 'eum'].includes(planType)) return sendJson(res, 400, { error: '편성표 종류를 선택해 주세요.' });
  return sendJson(res, 200, await getFormationSearchResults(formation, date, planType));
}

async function handleFormationPlanUpload(req, res) {
  let parsed;
  try { parsed = await parseMultipart(req); } catch (error) { return sendJson(res, 400, { error: error.message || '파일 업로드를 처리하지 못했습니다.' }); }
  const planType = cleanString(parsed.fields.planType).toLowerCase();
  const planDate = cleanString(parsed.fields.planDate);
  const title = cleanString(parsed.fields.title);
  if (!['ktx', 'eum'].includes(planType)) return sendJson(res, 400, { error: '편성표 종류를 KTX 또는 KTX-이음으로 선택해 주세요.' });
  if (!validateIsoDate(planDate)) return sendJson(res, 400, { error: '편성표 기준 날짜를 올바르게 선택해 주세요.' });
  const extension = path.extname(parsed.file.filename).toLowerCase();
  if (!['.xlsx', '.xlsm'].includes(extension)) return sendJson(res, 400, { error: 'Excel 통합 문서(.xlsx, .xlsm)만 업로드할 수 있습니다. 오래된 .xls 파일은 Excel에서 .xlsx로 저장한 뒤 올려 주세요.' });
  let plan;
  try {
    plan = await parseWorkbook(parsed.file.buffer, planType, planDate, parsed.file.filename, title);
  } catch (error) {
    return sendJson(res, 422, { error: error.message || '엑셀 편성표를 분석하지 못했습니다.' });
  }
  if (!storageConfigured()) return sendJson(res, 503, { error: 'Supabase 저장소 설정이 아직 없습니다. 안내된 SQL을 Supabase에 실행한 뒤 Render 환경 변수 SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY를 등록해 주세요.' });
  try {
    const resource = `${SUPABASE_TABLE}?on_conflict=plan_type%2Cplan_date`;
    const saved = await supabaseRequest(resource, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify({
        plan_type: plan.planType,
        plan_date: plan.date,
        title: plan.title,
        source_file: plan.sourceFile,
        row_count: plan.rows.length,
        rows: plan.rows,
        uploaded_at: new Date().toISOString()
      })
    });
    return sendJson(res, 200, { ok: true, message: `${PLAN_TYPE_NAMES[planType]} 편성표 ${plan.rows.length}행을 저장했습니다. (${plan.sourceSheet} 시트)`, plan: Array.isArray(saved) ? saved[0] : null });
  } catch (error) {
    console.error('편성표 저장 오류:', error.message);
    return sendJson(res, 502, { error: error.message });
  }
}

function serveStatic(res, pathname) {
  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  let decodedPath;
  try { decodedPath = decodeURIComponent(requestedPath); } catch { res.writeHead(400); return res.end('Bad Request'); }
  const filePath = path.resolve(PUBLIC_DIR, `.${decodedPath}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (error, contents) => {
    if (error) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not Found'); }
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cache-Control': path.basename(filePath) === 'index.html' || path.basename(filePath) === 'app.js' ? 'no-cache' : 'public, max-age=300' });
    res.end(contents);
  });
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && requestUrl.pathname === '/api/healthz') {
    return sendJson(res, 200, { ok: true, storageConfigured: storageConfigured(), publicUploadEnabled: true });
  }
  if (req.method === 'GET' && requestUrl.pathname === '/api/search') return handleSearch(req, res, requestUrl);
  if (req.method === 'GET' && requestUrl.pathname === '/api/formation-search') return handleFormationSearch(req, res, requestUrl);
  if (req.method === 'GET' && requestUrl.pathname === '/api/formation') {
    const trainNo = (requestUrl.searchParams.get('trainNo') || '').trim();
    const date = (requestUrl.searchParams.get('date') || '').trim();
    if (!/^\d{1,6}$/.test(trainNo) || !/^\d{8}$/.test(date)) return sendJson(res, 400, { error: '열차번호와 날짜를 올바르게 입력해 주세요.' });
    const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
    return sendJson(res, 200, await getFormationInfo(trainNo, iso));
  }
  if (req.method === 'POST' && requestUrl.pathname === '/api/formation-plans/upload') return handleFormationPlanUpload(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD, POST, DELETE' }); return res.end('Method Not Allowed'); }
  serveStatic(res, requestUrl.pathname);
});

server.listen(PORT, HOST, () => console.log(`TrainInfo Web is running at http://localhost:${PORT}`));
