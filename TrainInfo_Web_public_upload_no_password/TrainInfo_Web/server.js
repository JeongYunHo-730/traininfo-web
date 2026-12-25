'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const Busboy = require('busboy');
const ExcelJS = require('exceljs');
const { randomUUID } = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const KORAIL_ENDPOINT = 'https://www.korail.com/classes/com.korail.mobile.trainsInfo.TrainSchedule';
const FORMATION_PLANS_PATH = path.join(PUBLIC_DIR, 'formation-plans.json');
const FORMATION_PLANS = JSON.parse(fs.readFileSync(FORMATION_PLANS_PATH, 'utf8'));
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
const SUPABASE_TABLE = process.env.SUPABASE_TABLE || 'formation_plans';

// Parsed workbooks are kept briefly after preview so Save does not upload and
// parse the same Excel file a second time. The cache is bounded for Render Free.
const pendingPlanPreviews = new Map();
const PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000;
const PREVIEW_TOKEN_MAX_ITEMS = 6;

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

// Older uploads may already contain the same merged Excel route range repeated
// as a complete cycle (for example, J:N becoming the same four-stop route x5).
// Collapse repeated full route cycles (including partial trailing copies) while
// preserving distinct operating legs.
function compactRepeatedRoute(routeText) {
  const original = cleanString(routeText);
  if (!original) return '';
  const parts = original
    .split(/\s*(?:→|➜|⇒)\s*/)
    .map((part) => cleanString(part))
    .filter(Boolean);
  if (parts.length < 2) return original.replace(/\s*(?:→|➜|⇒)\s*/g, ' → ');

  // Excel data imported by older versions may contain the same full route
  // cycle repeated several times. Compare normalized tokens so whitespace,
  // line breaks and non-breaking spaces do not prevent de-duplication. Also
  // allow a final partial cycle (some merged-cell exports truncate the tail).
  const fingerprints = parts.map((part) => part.replace(/[\s\u00a0\u200b]+/g, ''));
  for (let period = 2; period <= Math.floor(parts.length / 2); period += 1) {
    let repeated = true;
    for (let index = period; index < parts.length; index += 1) {
      if (fingerprints[index] !== fingerprints[index % period]) {
        repeated = false;
        break;
      }
    }
    if (repeated) return parts.slice(0, period).join(' → ');
  }
  return parts.join(' → ');
}

// ExcelJS cells may contain null values, rich text, hyperlinks, formulas, or dates.
// Do not read cell.text directly: some empty/merged cells can throw
// "Cannot read properties of null (reading 'toString')" in ExcelJS.
function excelValueToText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    // Excel time cells are returned as Date objects based on the 1899 epoch.
    // Convert those to a displayable clock value for time-column parsing.
    if (value.getUTCFullYear() <= 1900) {
      return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
    }
    return value.toISOString();
  }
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
  if (!cell) return '';
  // In ExcelJS, merged cells can expose the master cell's value through
  // each merged position. Read only the top-left master cell so merged
  // route ranges (for example J:N) are not concatenated repeatedly.
  if (cell.isMerged && cell.master && cell.master.address !== cell.address) return '';
  return excelValueToText(cell.value);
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
  const namedSetTokenPattern = /(?:산|이음)\s*(\d{1,4})/g;
  while ((match = namedSetTokenPattern.exec(text)) !== null) {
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

function excelTimeText(value) {
  const text = cleanString(value);
  if (!text) return '';
  const clock = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (clock) return `${String(Number(clock[1])).padStart(2, '0')}:${clock[2]}`;
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric >= 0 && numeric < 1 && (text.includes('.') || text === '0')) {
    const minutes = Math.round(numeric * 24 * 60) % (24 * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }
  if (/^\d{4}$/.test(text)) return `${text.slice(0, 2)}:${text.slice(2, 4)}`;
  return '';
}

function clockMinutes(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(cleanString(value));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function flattenDepotText(value) {
  return cleanString(value).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function extractDepotNote(value) {
  const text = flattenDepotText(value);
  // Keep operational/inspection markers as details under the depot heading.
  // Examples: ES(완), ES~2699(3), MI~4955(18), LI, FGI, SWT, R/C.
  const matches = text.match(/(?:ES(?:\s*\([^)]*\))?|MI|FGI|SWT|LI|GI|TBO|R\/C)/gi) || [];
  return [...new Set(matches.map((item) => item.replace(/\s+/g, ' ').trim()))].join(' · ');
}

function isStationStablingLocation(value) {
  const text = flattenDepotText(value).replace(/[\s\r\n\t]/g, '');
  return /(?:주박|비대)$/.test(text);
}

function isPhysicalDepotLocation(value) {
  const text = flattenDepotText(value).replace(/[\s\r\n\t]/g, '');
  return /(?:기지|차량사업소)$/.test(text);
}

function canonicalDepotName(value) {
  const raw = flattenDepotText(value);
  if (!raw) return '';
  // Status tags such as /(ES) belong in the detail line, not in the location name.
  const displayText = raw
    .replace(/\(?\s*(?:ES(?:\s*\([^)]*\))?|FGI|SWT|LI|R\/C)\s*\)?/gi, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const displayCompact = displayText.replace(/\s+/g, '');
  if (!displayCompact) return '';

  // Station layover / non-depot stabling labels must stay separate from depots.
  // Preserve the readable source wording (e.g. 부전/부산단 주박).
  if (/(?:주박|비대)$/.test(displayCompact)) return displayText;

  const base = displayText.replace(/[\/\s]+/g, ' ').trim();
  const compact = base.replace(/\s+/g, '');
  // Repetition / inspection are notes under the same physical depot.
  const aliases = [
    [/^고양(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '고양기지'],
    [/^부산(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '부산기지'],
    [/^호남(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '호남기지'],
    [/^강릉(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '강릉기지'],
    [/^이문(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '이문기지'],
    [/^울산(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '울산기지'],
    [/^부발(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '부발기지'],
    [/^광주(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '광주기지'],
    [/^가야(?:기지|차량사업소)?(?:반복|검수|입고차량)?$/, '가야기지']
  ];
  for (const [pattern, canonical] of aliases) if (pattern.test(compact)) return canonical;
  const depot = /^([가-힣]+)(?:기지|차량사업소)$/.exec(compact);
  if (depot) return `${depot[1]}기지`;
  return compact;
}

function parseDepotDescriptor(value, arrivalStation = '', planType = 'ktx') {
  const raw = flattenDepotText(value);
  const note = extractDepotNote(raw);
  // Some schedules put the stabling/entry time inside the depot label,
  // e.g. 영주주박(00:19). Keep that time separate from the location name.
  const embeddedTimeMatch = /[（(]\s*((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)\s*[）)]/.exec(raw);
  const embeddedTime = embeddedTimeMatch ? excelTimeText(embeddedTimeMatch[1]) : '';
  const depotText = embeddedTimeMatch ? raw.replace(embeddedTimeMatch[0], ' ') : raw;
  let depot = canonicalDepotName(depotText);
  // Paired KTX-Eum depot columns share one cell; the terminal station resolves the side.
  const compact = depotText.replace(/[\s\r\n]/g, '');
  const station = cleanString(arrivalStation).replace(/\s+/g, '');
  if (planType === 'eum' && /이문/.test(compact) && /울산/.test(compact)) {
    depot = /(울산|부전|태화강|신경주|경주)/.test(station) ? '울산기지' : '이문기지';
  } else if (planType === 'eum' && /고양/.test(compact) && /강릉/.test(compact)) {
    depot = /(강릉|정동진)/.test(station) ? '강릉기지' : '고양기지';
  }
  return { depot, note, time: embeddedTime, raw };
}

function normalizeDepotLabel(value) {
  return canonicalDepotName(value);
}


function mergeDetailNotes(...values) {
  const parts = values.flatMap((value) => flattenDepotText(value).split(/\s*·\s*/g))
    .map((value) => value.trim()).filter(Boolean);
  return [...new Set(parts)].join(' · ');
}

function routeDepotMentions(route) {
  const matches = String(route || '').match(/[가-힣A-Za-z0-9·/]+(?:비대|주박)/g) || [];
  return [...new Set(matches.map(cleanString))];
}

function stationStablingLabel(value) {
  const text = flattenDepotText(value);
  if (!text) return '';
  const withoutEmbeddedTime = text.replace(/[（(]\s*(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\s*[）)]/g, ' ');
  const matches = withoutEmbeddedTime.match(/[가-힣]+(?:\/[가-힣]+)*\s*(?:주박|비대)/g) || [];
  for (const match of matches.reverse()) {
    const location = canonicalDepotName(match);
    if (isStationStablingLocation(location)) return location;
  }
  return '';
}

function stationStablingEmbeddedTime(value) {
  const text = flattenDepotText(value);
  const match = /[（(]\s*((?:[01]?\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?\s*[）)]/.exec(text);
  return match ? excelTimeText(match[1]) : '';
}

function stationStablingInRow(rowValues) {
  const values = Array.isArray(rowValues) ? rowValues : [];
  // The stabling label may appear in a departure column, a merged note cell,
  // or anywhere beside the operation block. Scan the whole row; never infer
  // a depot entry from the arrival clock alone.
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const raw = cleanString(values[index]);
    const location = stationStablingLabel(raw);
    if (location) return { location, raw, time: stationStablingEmbeddedTime(raw) };
  }
  return null;
}

function worksheetMergeReferences(worksheet) {
  return worksheet?.model && Array.isArray(worksheet.model.merges)
    ? worksheet.model.merges
    : Object.keys(worksheet?._merges || {});
}

function buildStationStablingMergeIndex(worksheet) {
  const byRow = new Map();
  // Index merge-master text once. The previous implementation scanned every
  // merged range for every parsed row, making wide KTX workbooks unnecessarily
  // slow during preview and again during save.
  for (const reference of worksheetMergeReferences(worksheet)) {
    const parts = String(reference).split(':');
    if (parts.length !== 2) continue;
    const start = parseA1Address(parts[0]);
    const end = parseA1Address(parts[1]);
    if (!start || !end) continue;
    const top = Math.min(start.row, end.row);
    const bottom = Math.max(start.row, end.row);
    const master = worksheet.getCell(top, Math.min(start.col, end.col));
    const text = excelCellToText(master);
    if (!stationStablingLabel(text)) continue;
    for (let row = top; row <= bottom; row += 1) {
      if (!byRow.has(row)) byRow.set(row, []);
      byRow.get(row).push(text);
    }
  }
  return byRow;
}

function stationStablingInWorksheetRow(rowNumber, rowValues, mergeTextByRow) {
  const candidates = [...(Array.isArray(rowValues) ? rowValues : []), ...(mergeTextByRow?.get(rowNumber) || [])];
  return stationStablingInRow(candidates);
}

function resolveDepotName(group, arrivalStation = '', planType = 'ktx') {
  return parseDepotDescriptor(group, arrivalStation, planType).depot;
}

function makeInventoryRow(formationValue, location, note, planType, sourceRow) {
  const formation = cleanString(formationValue);
  const formationNumbers = setNumbersFromCell(formation);
  if (!formation || !formationNumbers.length || !location) return null;
  return {
    dia: '기지 대기/검수',
    formation,
    formationNumber: formationNumbers.length === 1 ? formationNumbers[0] : '',
    formationNumbers,
    origin: '',
    destination: '',
    route: '',
    section: `${PLAN_TYPE_NAMES[planType]} 기지별 대기/검수 현황`,
    sourceRow,
    primaryTrainNos: [],
    secondaryTrainNos: [],
    isInventory: true,
    currentLocation: cleanString(location),
    locationNote: cleanString(note),
    isIdle: true
  };
}

function excelFillKey(cell) {
  if (!cell || !cell.fill || cell.fill.type !== 'pattern' || cell.fill.pattern !== 'solid') return '';
  const color = cell.fill.fgColor || cell.fill.bgColor || {};
  if (color.argb) return `argb:${String(color.argb).toUpperCase()}`;
  if (color.rgb) return `rgb:${String(color.rgb).toUpperCase()}`;
  if (color.theme !== undefined && color.theme !== null) {
    const tint = Number(color.tint || 0);
    return `theme:${color.theme}:tint:${Math.round(tint * 10000) / 10000}`;
  }
  if (color.indexed !== undefined && color.indexed !== null) return `indexed:${color.indexed}`;
  return '';
}

function depotNameFromLabel(value) {
  // Only explicit depot-name legend cells establish a color-to-depot mapping.
  // Plain station names and formation-name cells (e.g. 이음07/이음31) are never legend entries.
  const text = cleanString(value).replace(/[\s\r\n\t]+/g, '');
  if (/^강릉(?:기지|차량사업소)$/.test(text)) return '강릉기지';
  if (/^고양(?:기지|차량사업소)$/.test(text)) return '고양기지';
  if (/^이문(?:기지|차량사업소)$/.test(text)) return '이문기지';
  if (/^울산(?:기지|차량사업소)$/.test(text)) return '울산기지';
  if (/^부발(?:기지|차량사업소)$/.test(text)) return '부발기지';
  if (/^부산(?:기지|차량사업소)$/.test(text)) return '부산기지';
  if (/^호남(?:기지|차량사업소)$/.test(text)) return '호남기지';
  return '';
}

function depotGroupName(value, arrivalStation = '', planType = 'ktx') {
  const raw = cleanString(value).replace(/\s+/g, '');
  if (!raw) return '';
  if (planType === 'eum') return resolveDepotName(raw, arrivalStation, planType);
  if (/고양/.test(raw)) return '고양기지';
  if (/부산/.test(raw)) return '부산기지';
  if (/호남/.test(raw)) return '호남기지';
  if (/강릉/.test(raw)) return '강릉기지';
  if (/이문/.test(raw)) return '이문기지';
  if (/울산/.test(raw)) return '울산기지';
  if (/부발/.test(raw)) return '부발기지';
  return normalizeDepotLabel(raw);
}

function parseA1Address(address) {
  const match = /^([A-Z]+)(\d+)$/i.exec(String(address || ''));
  if (!match) return null;
  let col = 0;
  for (const char of match[1].toUpperCase()) col = col * 26 + char.charCodeAt(0) - 64;
  return { row: Number(match[2]), col };
}

function buildMergeMasterBoundsIndex(worksheet) {
  const byMaster = new Map();
  for (const reference of worksheetMergeReferences(worksheet)) {
    const parts = String(reference).split(':');
    if (parts.length !== 2) continue;
    const a = parseA1Address(parts[0]);
    const b = parseA1Address(parts[1]);
    if (!a || !b) continue;
    const bounds = {
      top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
      left: Math.min(a.col, b.col), right: Math.max(a.col, b.col)
    };
    byMaster.set(`${bounds.top}:${bounds.left}`, bounds);
  }
  return byMaster;
}

function mergedBoundsForCell(worksheet, cell, mergeBoundsByMaster = null) {
  const defaultBounds = { top: cell.row, bottom: cell.row, left: cell.col, right: cell.col };
  return mergeBoundsByMaster?.get(`${cell.row}:${cell.col}`) || defaultBounds;
}

function buildEumDepotColorMap(worksheet) {
  const map = new Map();
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    row.eachCell({ includeEmpty: true }, (cell) => {
      const depot = depotNameFromLabel(excelCellToText(cell));
      const color = excelFillKey(cell);
      if (depot && color) map.set(color, depot);
    });
  });
  return map;
}

function getDepotFromRowColor(worksheet, rowNumber, inboundDepotColumns, colorMap) {
  if (!colorMap || !colorMap.size || !Array.isArray(inboundDepotColumns) || !inboundDepotColumns.length) return null;
  const row = worksheet.getRow(rowNumber);
  // Only actual inbound-depot time cells participate. Ignore formation cells,
  // arrival train-number cells, and colored-but-empty cells. A fill alone is
  // not proof of a depot entry; the cell must contain an explicit clock time.
  for (const column of inboundDepotColumns) {
    const cell = row.getCell(column + 1);
    const color = excelFillKey(cell);
    const time = excelTimeText(excelCellToText(cell));
    if (color && colorMap.has(color) && time) {
      return { depot: colorMap.get(color), time, color };
    }
  }
  return null;
}

function inspectionDepotFromTitle(value) {
  const text = flattenDepotText(value).replace(/[\s\r\n]+/g, '').replace(/[\/]/g, '');
  const match = /^(.+?)(?:기지|차량사업소)검수$/.exec(text);
  if (!match) return '';
  const base = match[1];
  const aliases = {
    고양: '고양기지', 부산: '부산기지', 호남: '호남기지', 강릉: '강릉기지',
    이문: '이문기지', 울산: '울산기지', 부발: '부발기지', 가야: '가야기지',
    광주: '광주기지'
  };
  return aliases[base] || `${base}기지`;
}

function inventoryVehiclePrefix(cell) {
  const format = String(cell && cell.numFmt || '')
    .replace(/\\/g, '').replace(/"/g, '').replace(/\s+/g, '').toUpperCase();
  const prefixes = ['KTX-산천', 'KTX산천', 'KTX', '산천', '청룡', 'SRT', '이음', '원', '산', '청', 'S', 'K'];
  return prefixes.find((prefix) => format.includes(prefix.toUpperCase())) || '';
}

function formatInventoryFormation(cell, rawValue) {
  const raw = cleanString(rawValue).replace(/^\s*\/\s*/, '');
  if (!/^\d{1,4}$/.test(raw)) return '';
  const prefix = inventoryVehiclePrefix(cell);
  if (!prefix) return '';
  const number = prefix === 'KTX' ? raw.padStart(2, '0') : raw;
  return `${prefix}${number}`;
}

function flattenInventoryNote(value) {
  return cleanString(value).split(/[\r\n\/]+/).map((part) => flattenDepotText(part)).filter(Boolean).join(' · ').replace(/\s*#\s*/g, ' #');
}

function parseKtxDepotInventoryRows(worksheet) {
  const headings = [];
  const tableHeaderRows = new Set();
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    const texts = [];
    row.eachCell({ includeEmpty: true }, (cell) => {
      const value = excelCellToText(cell);
      if (!value) return;
      texts.push(normalizePlanHeader(value));
      const depot = inspectionDepotFromTitle(value);
      if (depot) headings.push({ row: row.number, depot });
    });
    if (texts.includes('dia') && texts.includes('편성')) tableHeaderRows.add(row.number);
  });
  if (!headings.length) return [];

  headings.sort((a, b) => a.row - b.row);
  const result = [];
  const seen = new Set();
  for (let headingIndex = 0; headingIndex < headings.length; headingIndex += 1) {
    const heading = headings[headingIndex];
    const nextHeading = headings[headingIndex + 1];
    const maxRow = Math.max(Number(worksheet.rowCount) || 0, heading.row);
    for (let rowNumber = heading.row; rowNumber <= maxRow; rowNumber += 1) {
      if (rowNumber > heading.row && (nextHeading && rowNumber >= nextHeading.row || tableHeaderRows.has(rowNumber))) break;
      const row = worksheet.getRow(rowNumber);
      if (rowNumber > heading.row && !row.hasValues) break;
      row.eachCell({ includeEmpty: false }, (cell) => {
        const raw = excelCellToText(cell);
        const displayFormation = formatInventoryFormation(cell, raw);
        if (!displayFormation) return;
        const note = flattenInventoryNote(excelCellToText(row.getCell(cell.col + 1)));
        const key = `${heading.depot}|${displayFormation}`;
        if (seen.has(key)) return;
        seen.add(key);
        const item = makeInventoryRow(raw, heading.depot, note, 'ktx', rowNumber);
        if (!item) return;
        item.formation = displayFormation;
        item.formationNumber = displayFormation;
        item.dia = '기지 입고차량';
        item.section = heading.depot;
        item.currentLocation = heading.depot;
        item.locationNote = note;
        item.vehicleType = displayFormation.replace(/\d+$/, '');
        item.inventoryStatus = 'maintenance';
        result.push(item);
      });
    }
  }
  return result;
}

function parseDepotInventoryRows(worksheet, planType, colorMap = new Map(), mergeBoundsByMaster = null) {
  if (planType === 'ktx') return parseKtxDepotInventoryRows(worksheet);
  if (planType !== 'eum') return [];
  const labels = [];
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    row.eachCell({ includeEmpty: true }, (cell) => {
      const depot = depotNameFromLabel(excelCellToText(cell));
      const fill = excelFillKey(cell);
      if (!depot || !fill) return;
      const bounds = mergedBoundsForCell(worksheet, cell, mergeBoundsByMaster);
      labels.push({ depot, fill, bounds, address: cell.address });
    });
  });

  const maxColumn = Math.max(Number(worksheet.columnCount) || 0, 28);
  const midpoint = Math.floor(maxColumn / 2);
  const inventoryRows = [];
  const seen = new Set();
  for (const label of labels) {
    const endColumn = label.bounds.left <= midpoint ? midpoint : maxColumn;
    const startColumn = label.bounds.right + 1;
    if (startColumn > endColumn) continue;
    for (let rowNumber = label.bounds.top; rowNumber <= label.bounds.bottom; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      for (let column = startColumn; column <= endColumn; column += 1) {
        const cell = row.getCell(column);
        const value = excelCellToText(cell);
        // Inventory cells contain a plain set number (e.g. 18, 05) or a named set (이음13).
        // Notes, inspection labels and date ranges are intentionally ignored.
        if (!/^(?:\d{1,3}|(?:이음|산)\s*\d{1,3})$/.test(value)) continue;
        const key = `${label.depot}|${value.replace(/\s+/g, '')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const note = flattenInventoryNote(excelCellToText(row.getCell(column + 2)));
        const item = makeInventoryRow(value, label.depot, note, planType, rowNumber);
        if (item) {
          // Depot is inherited from the depot-name cell's merged block/area.
          // The fill color of this formation-name cell is deliberately ignored.
          item.depotColor = label.fill;
          item.inventoryStatus = /(검수|정비|삭정|차축|모터불량|충당|ES(?:\b|\s|\()|MI(?:\b|\s|~)|LI(?:\b|\s|~)|TBO|SWT|FGI|R\/C)/i.test(note) ? 'maintenance' : 'stabled';
          inventoryRows.push(item);
        }
      }
    }
  }
  return inventoryRows;
}

function normalizePlanHeader(value) {
  return normalizeHeader(value).replace(/[\/\\]/g, '');
}

function findTimeStationPair(matrix, rowStart, rowEnd, firstColumn, secondColumn) {
  const score = (column) => {
    let timeCount = 0;
    let textCount = 0;
    for (let index = rowStart; index < Math.min(rowEnd, rowStart + 18); index += 1) {
      const value = cellText(matrix[index] || [], column);
      if (!value) continue;
      if (excelTimeText(value)) timeCount += 1;
      else if (/[가-힣]/.test(value)) textCount += 1;
    }
    return timeCount * 3 + textCount;
  };
  const firstScore = score(firstColumn);
  const secondScore = score(secondColumn);
  return firstScore >= secondScore
    ? { timeColumn: firstColumn, stationColumn: secondColumn }
    : { timeColumn: secondColumn, stationColumn: firstColumn };
}

function depotNamesFromGroupHeader(value) {
  // KTX-Eum headers commonly stack two depot names in one cell, for example
  // "고양\n강릉" and "이문\n울산". ExcelJS returns the line break as part
  // of the cell value, so do not require a slash between the depot names.
  const compact = cleanString(value)
    .replace(/[\s\r\n\t]+/g, '')
    .replace(/(?:차량사업소|기지)/g, '')
    .replace(/[\/·,、|()（）_-]/g, '');
  if (!compact) return [];

  const knownDepots = ['고양', '부산', '호남', '강릉', '이문', '울산', '부발'];
  const found = [];
  let remaining = compact;
  while (remaining) {
    const matched = knownDepots.find((name) => remaining.startsWith(name));
    if (!matched) return [];
    found.push(matched);
    remaining = remaining.slice(matched.length);
  }
  return found;
}

function findGroupHeader(matrix, headerRowIndex, arrivalTrainCol) {
  for (let rowIndex = headerRowIndex + 1; rowIndex <= Math.min(headerRowIndex + 3, matrix.length - 1); rowIndex += 1) {
    const row = matrix[rowIndex] || [];
    const groupColumns = [];
    row.forEach((value, column) => {
      const depotNames = depotNamesFromGroupHeader(value);
      if (depotNames.length) groupColumns.push({ column, label: cleanString(value), depotNames });
    });
    if (groupColumns.length >= 2) {
      return {
        rowIndex,
        outbound: groupColumns.filter((item) => item.column < arrivalTrainCol),
        inbound: groupColumns.filter((item) => item.column > arrivalTrainCol)
      };
    }
  }
  return { rowIndex: headerRowIndex + 1, outbound: [], inbound: [] };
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
  if (hasWeekdaySheets && !matchingSheet) throw new Error(`선택한 날짜는 ${weekdayName}요일이지만 엑셀에 해당 요일 시트가 없습니다.`);
  const worksheet = matchingSheet || workbook.worksheets[0];

  const matrix = [];
  worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const columnCount = Math.max(Number(worksheet.columnCount) || 0, Number(row.cellCount) || 0);
    matrix[rowNumber - 1] = Array.from({ length: columnCount }, (_, index) => excelCellToText(row.getCell(index + 1)));
  });
  if (!matrix.length) throw new Error('엑셀 시트에 데이터가 없습니다.');

  const formationAliases = ['편성', '편성번호', '차량편성', '차량편성번호', '차량번호', '열차편성', '편성no', '편성정보'];
  const diaAliases = ['dia', '다이아', '운용dia'];
  const routeAliases = ['행로', '운행행로', '운행열차', '열차번호', '운행번호', '열차운행번호', '운행구간', '운행열번'];
  const sectionAliases = ['기지', '소속기지', '출고기지', '차량기지'];
  const aliasIndex = (headers, aliases) => headers.findIndex((header) => aliases.some((alias) => header === alias || (alias.length >= 3 && header.startsWith(alias))));

  // Weekday workbooks may place operating tables at different row positions,
  // and KTX workbooks may contain several depot-specific blocks. Discover all
  // header blocks from their labels instead of relying on fixed row numbers.
  const blocks = [];
  for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
    const headers = (matrix[rowIndex] || []).map(normalizePlanHeader);
    const formationCol = aliasIndex(headers, formationAliases);
    if (formationCol < 0) continue;
    const diaCol = aliasIndex(headers, diaAliases);
    const sectionCol = aliasIndex(headers, sectionAliases);
    const routeCols = [];
    headers.forEach((header, column) => {
      if (routeAliases.some((alias) => header === alias || (alias.length >= 3 && header.startsWith(alias)))) routeCols.push(column);
    });
    if (routeCols.length) blocks.push({ rowIndex, formationCol, diaCol, sectionCol, routeCols });
  }
  if (!blocks.length) {
    throw new Error('엑셀에서 편성/편성번호 및 행로 열 제목을 찾지 못했습니다. 선택 날짜의 요일 시트와 열 제목을 확인해 주세요.');
  }

  const stationStablingMergeIndex = buildStationStablingMergeIndex(worksheet);
  const mergeBoundsByMaster = buildMergeMasterBoundsIndex(worksheet);
  const eumDepotColors = planType === 'eum' ? buildEumDepotColorMap(worksheet) : new Map();
  const inventoryRows = parseDepotInventoryRows(worksheet, planType, eumDepotColors, mergeBoundsByMaster);
  const inventorySourceRows = new Set(inventoryRows.map((row) => row.sourceRow).filter((value) => Number.isInteger(value)));
  const rows = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    const nextBlock = blocks[blockIndex + 1];
    const blockEnd = nextBlock ? nextBlock.rowIndex : matrix.length;
    const headerRow = matrix[block.rowIndex] || [];
    const normalizedHeaders = headerRow.map(normalizePlanHeader);
    const departureTrainCol = aliasIndex(normalizedHeaders, ['출고열번', '출발열번', '출발열차번호', '출발열번']);
    const arrivalTrainCol = aliasIndex(normalizedHeaders, ['도착열번', '도착열차번호', '도착열번']);
    const remarkCol = normalizedHeaders.findIndex((header) => header.includes('비고') || header.includes('특이사항'));
    const groupHeader = findGroupHeader(matrix, block.rowIndex, arrivalTrainCol >= 0 ? arrivalTrainCol : Math.max(...block.routeCols));
    const groupRow = matrix[groupHeader.rowIndex] || [];
    const arrivalPair = arrivalTrainCol >= 0
      ? findTimeStationPair(matrix, groupHeader.rowIndex + 1, blockEnd, arrivalTrainCol + 1, arrivalTrainCol + 2)
      : { timeColumn: -1, stationColumn: -1 };
    const departurePair = departureTrainCol >= 0
      ? findTimeStationPair(matrix, groupHeader.rowIndex + 1, blockEnd, Math.max(0, departureTrainCol - 2), departureTrainCol - 1)
      : { timeColumn: -1, stationColumn: -1 };

    const inboundDepotColumns = groupHeader.inbound.map((item) => item.column);
    const outboundDepotColumns = groupHeader.outbound.map((item) => item.column);
    const dataStart = Math.max(block.rowIndex + 1, groupHeader.rowIndex + 1);

    for (let rowIndex = dataStart; rowIndex < blockEnd; rowIndex += 1) {
      if (inventorySourceRows.has(rowIndex + 1)) continue;
      const row = matrix[rowIndex] || [];
      const formation = cellText(row, block.formationCol);
      const routeParts = [...new Set(block.routeCols.map((column) => cellText(row, column)).filter(Boolean))];
      const route = compactRepeatedRoute(routeParts.join(' → '));
      const dia = cellText(row, block.diaCol);
      if (!formation && !route && !dia) continue;
      // Ignore title rows, section separators and repeated header labels.
      if (normalizePlanHeader(formation) === '편성' || /기지$/.test(formation)) continue;

      const trainNumbers = extractTrainNumbers(route);
      const formationNumbers = setNumbersFromCell(formation);
      const arrivalTime = arrivalPair.timeColumn >= 0 ? excelTimeText(cellText(row, arrivalPair.timeColumn)) : '';
      const arrivalStation = arrivalPair.stationColumn >= 0 ? cellText(row, arrivalPair.stationColumn) : '';
      const colorDepot = planType === 'eum'
        ? getDepotFromRowColor(worksheet, rowIndex + 1, inboundDepotColumns, eumDepotColors)
        : null;
      const finalDepotOptions = [];
      const explicitStationOptions = [];

      if (planType === 'eum' && colorDepot) {
        finalDepotOptions.push({ depot: colorDepot.depot, time: colorDepot.time || '', note: '', source: 'depot-color' });
      }
      // Explicit station stabling labels (강릉주박/청량리비대) take precedence over
      // a colored depot-time cell in the same paired header block.
      for (const item of groupHeader.inbound) {
        const raw = cellText(row, item.column);
        if (!raw) continue;
        const descriptor = parseDepotDescriptor(raw, arrivalStation, planType);
        if (descriptor.depot && isStationStablingLocation(descriptor.depot)) {
          explicitStationOptions.push({ depot: descriptor.depot, time: descriptor.time || '', note: descriptor.note, source: 'explicit-station' });
          continue;
        }
        const time = excelTimeText(raw);
        if (time) {
          const depot = depotGroupName(item.label, arrivalStation, planType);
          if (depot && !finalDepotOptions.some((option) => option.depot === depot && option.time === time)) {
            finalDepotOptions.push({ depot, time, note: '', source: 'depot-time-cell' });
          }
        } else if (descriptor.depot) {
          finalDepotOptions.push({ depot: descriptor.depot, time: descriptor.time || '', note: descriptor.note, source: 'depot-label-cell' });
        }
      }
      const routeTailToken = route.split(/\s*(?:→|➜|⇒)\s*/).map(cleanString).filter(Boolean).at(-1) || '';
      if (isStationStablingLocation(routeTailToken)) {
        explicitStationOptions.unshift({ depot: canonicalDepotName(routeTailToken), time: '', note: '', source: 'route-tail-station' });
      }
      // A station-stabling label is a location, never a physical depot entry.
      // Prefer the arrival-side depot cells, then the route tail, then any
      // explicit station-stabling note to the right of the arrival train column.
      const allRowStationLabel = stationStablingInWorksheetRow(rowIndex + 1, row, stationStablingMergeIndex);
      const rightSideStationLabels = arrivalTrainCol >= 0
        ? row.slice(arrivalTrainCol + 1).map(stationStablingLabel).filter(Boolean)
        : [];
      const explicitStationLocation = explicitStationOptions[0]?.depot
        || stationStablingLabel(routeTailToken)
        || rightSideStationLabels.at(-1)
        || allRowStationLabel?.location
        || '';
      const finalDepot = explicitStationLocation
        ? null
        : (finalDepotOptions.find((option) => option.time) || finalDepotOptions[0] || null);
      const routeLocations = routeDepotMentions(route);
      const departureBaseValues = outboundDepotColumns.map((column) => cellText(row, column)).filter(Boolean);
      const departureBase = departureBaseValues.find((value) => /(기지|주박|반복|비대|대기|검수|ES|출고)/i.test(value)) || '';
      const remarkText = remarkCol >= 0 ? cellText(row, remarkCol) : '';
      const stationNote = explicitStationOptions[0]?.note || extractDepotNote(allRowStationLabel?.raw || rightSideStationLabels.at(-1) || '');
      const depotNote = mergeDetailNotes(finalDepot?.note, stationNote, ...departureBaseValues.map(extractDepotNote), extractDepotNote(remarkText));
      const hasTrainOperation = trainNumbers.primaryTrainNos.length > 0 || trainNumbers.secondaryTrainNos.length > 0;
      let currentLocation = !hasTrainOperation ? (explicitStationLocation || routeLocations.at(-1) || departureBase || (/^(?:[가-힣]+기지|[가-힣]+비대|[가-힣]+주박)$/.test(route) ? route : '')) : '';
      if (currentLocation) currentLocation = canonicalDepotName(currentLocation) || currentLocation;
      if (!hasTrainOperation && !currentLocation && colorDepot) currentLocation = colorDepot.depot;

      const arrivalMinutes = clockMinutes(arrivalTime);
      // Do not equate a station arrival with depot entry. Only an explicit
      // time from the inbound depot columns (or a time embedded in a depot
      // label) can be shown as a physical-depot entry time.
      const finalDepotTime = finalDepot?.time || '';
      const entryMinutes = finalDepotTime ? clockMinutes(finalDepotTime) : null;
      const finalDepotNextDay = arrivalMinutes !== null && entryMinutes !== null && entryMinutes < arrivalMinutes;
      const departureTime = departurePair.timeColumn >= 0 ? excelTimeText(cellText(row, departurePair.timeColumn)) : '';
      const departureStation = departurePair.stationColumn >= 0 ? cellText(row, departurePair.stationColumn) : '';

      rows.push({
        dia,
        formation,
        formationNumber: /^\d{1,4}$/.test(formation) ? formation.replace(/^0+(?=\d)/, '') : (formationNumbers.length === 1 ? formationNumbers[0] : ''),
        formationNumbers,
        origin: departureStation,
        destination: arrivalStation,
        departureTime,
        departureStation,
        departureTrainNo: departureTrainCol >= 0 ? cellText(row, departureTrainCol) : '',
        arrivalTrainNo: arrivalTrainCol >= 0 ? cellText(row, arrivalTrainCol) : '',
        arrivalStation,
        arrivalTime,
        finalDepot: finalDepot?.depot || '',
        finalDepotTime,
        finalDepotNote: depotNote,
        finalDepotNextDay,
        route,
        routeLocations,
        currentLocation,
        finalStationLocation: hasTrainOperation ? explicitStationLocation : '',
        stationStablingTime: explicitStationLocation ? (allRowStationLabel?.time || explicitStationOptions[0]?.time || stationStablingEmbeddedTime(routeTailToken) || '') : '',
        isIdle: !hasTrainOperation && Boolean(currentLocation),
        section: cellText(row, block.sectionCol) || (planType === 'ktx' ? 'KTX 편성운용계획' : 'KTX-이음 차량편성표'),
        sourceRow: rowIndex + 1,
        primaryTrainNos: trainNumbers.primaryTrainNos,
        secondaryTrainNos: trainNumbers.secondaryTrainNos,
        depotColorDetected: Boolean(colorDepot),
        depotColorKey: colorDepot?.color || ''
      });
    }
  }

  rows.push(...inventoryRows);
  if (!rows.some((row) => row.formationNumbers.length || row.primaryTrainNos.length || row.secondaryTrainNos.length)) {
    throw new Error('편성표에서 검색 가능한 데이터 행을 찾지 못했습니다. 편성번호와 행로/기지 현황을 확인해 주세요.');
  }
  const title = cleanString(titleOverride) || `${PLAN_TYPE_NAMES[planType]} 편성표`;
  return {
    planType,
    date: planDate,
    title,
    sourceFile,
    sourceSheet: worksheet.name,
    selectedWeekday: weekdayName,
    hasWeekdaySheets,
    workbookSheets: workbook.worksheets.map((sheet) => sheet.name),
    headerBlockCount: blocks.length,
    depotColorLegendCount: eumDepotColors.size,
    rows
  };
}

function extractDateFromFilename(filename) {
  const name = cleanString(filename);
  let match = /(20\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(name);
  if (match) return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[3])).padStart(2, '0')}`;
  match = /(?:^|\D)(\d{2})[.\-_](\d{1,2})[.\-_](\d{1,2})(?:\D|$)/.exec(name);
  if (match) return `20${match[1]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[3])).padStart(2, '0')}`;
  return '';
}

function displayedFormationKey(row, planType) {
  const values = Array.isArray(row.formationNumbers) ? row.formationNumbers : [];
  const raw = String(row.formationNumber || values[0] || row.formation || '').trim();
  if (!raw) return '';
  if (planType === 'eum' && /^\d{1,2}$/.test(raw)) return String(Number(raw) + 500);
  return raw;
}

function formationSignatureMap(rows, planType) {
  const map = new Map();
  for (const row of (Array.isArray(rows) ? rows : [])) {
    const keys = (Array.isArray(row.formationNumbers) ? row.formationNumbers : []).map((value) => {
      const raw = String(value).replace(/^0+(?=\d)/, '');
      return planType === 'eum' && /^\d{1,2}$/.test(raw) ? String(Number(raw) + 500) : raw;
    });
    if (!keys.length) {
      const fallback = displayedFormationKey(row, planType);
      if (fallback) keys.push(fallback);
    }
    const signature = JSON.stringify({
      route: cleanString(row.route).replace(/\s+/g, ''),
      primary: [...(row.primaryTrainNos || [])].map(String).sort(),
      secondary: [...(row.secondaryTrainNos || [])].map(String).sort(),
      departureTime: cleanString(row.departureTime),
      arrivalTime: cleanString(row.arrivalTime),
      arrivalStation: cleanString(row.arrivalStation || row.destination),
      finalDepot: cleanString(row.finalDepot),
      finalDepotTime: cleanString(row.finalDepotTime),
      location: cleanString(row.currentLocation),
      note: cleanString(row.locationNote || row.finalDepotNote)
    });
    for (const key of keys) {
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(signature);
    }
  }
  for (const [key, signatures] of map) map.set(key, signatures.sort().join('||'));
  return map;
}

function comparePlanWithExisting(plan, existingPlan) {
  if (!existingPlan) return { hasExisting: false, previousRowCount: 0, addedCount: 0, removedCount: 0, changedCount: 0, unchangedCount: 0 };
  const oldMap = formationSignatureMap(existingPlan.rows, plan.planType);
  const newMap = formationSignatureMap(plan.rows, plan.planType);
  const oldKeys = new Set(oldMap.keys());
  const newKeys = new Set(newMap.keys());
  let changedCount = 0;
  let unchangedCount = 0;
  for (const key of newKeys) {
    if (!oldKeys.has(key)) continue;
    if (oldMap.get(key) === newMap.get(key)) unchangedCount += 1;
    else changedCount += 1;
  }
  return {
    hasExisting: true,
    previousRowCount: Number(existingPlan.row_count || (existingPlan.rows || []).length || 0),
    previousFormationCount: oldKeys.size,
    currentFormationCount: newKeys.size,
    addedCount: [...newKeys].filter((key) => !oldKeys.has(key)).length,
    removedCount: [...oldKeys].filter((key) => !newKeys.has(key)).length,
    changedCount,
    unchangedCount
  };
}

function previewSummary(plan, existingPlan = null) {
  const rows = Array.isArray(plan.rows) ? plan.rows : [];
  const formationSet = new Set();
  const depotCounts = new Map();
  const trainOwners = new Map();
  const duplicateRows = new Map();
  let operatingCount = 0;
  let stabledCount = 0;
  let inventoryCount = 0;
  let missingFormationCount = 0;
  let missingRouteCount = 0;
  let missingDepotTimeCount = 0;
  let colorMappedRowCount = 0;
  let stationStablingCount = 0;
  let physicalDepotCount = 0;
  let unclassifiedOperatingRows = 0;

  for (const row of rows) {
    const numbers = Array.isArray(row.formationNumbers) ? row.formationNumbers : [];
    const formationKeys = numbers.map((number) => {
      const normalized = String(number).replace(/^0+(?=\d)/, '');
      return plan.planType === 'eum' && /^\d{1,2}$/.test(normalized) ? String(Number(normalized) + 500) : normalized;
    }).filter(Boolean);
    formationKeys.forEach((number) => formationSet.add(number));
    if (!formationKeys.length && !row.formation) missingFormationCount += 1;

    const hasOperation = !row.isInventory && ((row.primaryTrainNos || []).length || (row.secondaryTrainNos || []).length);
    if (hasOperation) operatingCount += 1;
    else if (row.isInventory || row.isIdle || row.currentLocation) stabledCount += 1;
    if (row.isInventory) inventoryCount += 1;
    if (!row.isInventory && row.route && !(row.primaryTrainNos || []).length && !(row.secondaryTrainNos || []).length) missingRouteCount += 1;
    if (row.finalDepot && !isStationStablingLocation(row.finalDepot) && row.arrivalTime && !row.finalDepotTime) missingDepotTimeCount += 1;
    if (row.depotColorDetected) colorMappedRowCount += 1;
    if (isStationStablingLocation(row.currentLocation) || isStationStablingLocation(row.finalDepot)) stationStablingCount += 1;
    if (isPhysicalDepotLocation(row.currentLocation) || isPhysicalDepotLocation(row.finalDepot)) physicalDepotCount += 1;
    if (plan.planType === 'eum' && hasOperation && !row.finalDepot && !row.currentLocation && !row.depotColorDetected) unclassifiedOperatingRows += 1;

    const depot = cleanString(row.currentLocation || row.finalDepot);
    if (depot) depotCounts.set(depot, (depotCounts.get(depot) || 0) + 1);

    const formationKey = formationKeys[0] || displayedFormationKey(row, plan.planType);
    const routeFingerprint = cleanString(row.route).replace(/[\s\u00a0\u200b]+/g, '');
    if (formationKey && routeFingerprint) {
      const duplicateKey = `${formationKey}|${routeFingerprint}`;
      duplicateRows.set(duplicateKey, (duplicateRows.get(duplicateKey) || 0) + 1);
    }
    for (const trainNo of (row.primaryTrainNos || []).map(String)) {
      if (!trainOwners.has(trainNo)) trainOwners.set(trainNo, new Set());
      if (formationKey) trainOwners.get(trainNo).add(formationKey);
    }
  }

  const warnings = [];
  const blockingIssues = [];
  if (!formationSet.size) blockingIssues.push('인식된 편성번호가 없습니다. 편성표 열 제목과 셀 형식을 확인해 주세요.');
  if (!rows.length) blockingIssues.push('저장할 수 있는 데이터 행이 없습니다.');
  if (plan.planType === 'eum' && !Number(plan.depotColorLegendCount || 0)) {
    blockingIssues.push('이음 편성표에서 기지 색상 범례를 찾지 못했습니다. 기지명이 적힌 색상 셀이 포함된 요일 시트인지 확인해 주세요.');
  }
  if (missingFormationCount) warnings.push(`편성번호가 비어 있는 행 ${missingFormationCount}개가 있습니다.`);
  if (missingRouteCount) warnings.push(`행로는 있지만 열차번호를 추출하지 못한 행 ${missingRouteCount}개가 있습니다.`);
  const duplicateFormationRouteCount = [...duplicateRows.values()].filter((count) => count > 1).length;
  if (duplicateFormationRouteCount) warnings.push(`같은 편성·행로가 반복된 조합 ${duplicateFormationRouteCount}개가 있습니다. 중복 블록인지 확인해 주세요.`);
  const conflictingTrainNumbers = [...trainOwners.entries()].filter(([, owners]) => owners.size > 1).map(([trainNo]) => trainNo);
  if (conflictingTrainNumbers.length) warnings.push(`동일한 주 운행 열차번호가 여러 편성에 연결된 항목 ${conflictingTrainNumbers.length}개가 있습니다: ${conflictingTrainNumbers.slice(0, 8).join(', ')}번.`);
  if (missingDepotTimeCount) warnings.push(`도착역은 있으나 기지 입고 시각을 읽지 못한 행 ${missingDepotTimeCount}개가 있습니다. 시간 미기재가 맞는지 확인해 주세요.`);
  if (plan.planType === 'eum' && unclassifiedOperatingRows) warnings.push(`운행 행로 ${unclassifiedOperatingRows}개에서 기지 색상을 연결하지 못했습니다. 기지명 셀의 색상 범례와 실제 입고 시간 셀을 확인해 주세요.`);
  if (plan.planType === 'eum' && ![...depotCounts.keys()].length) warnings.push('기지 또는 역 주박 위치를 읽은 항목이 없습니다. 엑셀의 OO기지 범례 셀 색상과 주박 기재 여부를 확인해 주세요.');
  if (plan.planType === 'eum' && !stationStablingCount && rows.some((row) => /주박|비대/.test(cleanString(row.route)))) warnings.push('행로에는 주박/비대 표기가 있지만 위치 정보로 분류된 항목이 없습니다. 병합 셀 또는 비고 영역을 확인해 주세요.');

  const filenameDate = extractDateFromFilename(plan.sourceFile);
  if (filenameDate && filenameDate !== plan.date) warnings.push(`파일명 날짜(${filenameDate})와 선택한 기준 날짜(${plan.date})가 다릅니다. 의도한 날짜인지 확인해 주세요.`);
  if (!plan.hasWeekdaySheets && (plan.workbookSheets || []).length > 1) warnings.push(`요일별 시트를 찾지 못해 '${plan.sourceSheet}' 시트를 사용했습니다. 올바른 시트인지 확인해 주세요.`);
  if (plan.hasWeekdaySheets && plan.sourceSheet && !plan.sourceSheet.toLowerCase().includes(plan.selectedWeekday)) warnings.push(`선택 날짜의 ${plan.selectedWeekday}요일 시트 대신 '${plan.sourceSheet}' 시트가 선택되었습니다. 날짜/시트를 확인해 주세요.`);

  const samples = rows.filter((row) => (row.formationNumbers || []).length || row.currentLocation || row.finalDepot).slice(0, 8).map((row) => ({
    formation: cleanString(row.formation),
    displayFormation: plan.planType === 'eum' && /^\d{1,2}$/.test(cleanString(row.formationNumber)) ? String(Number(row.formationNumber) + 500) : cleanString(row.formationNumber || row.formation),
    dia: cleanString(row.dia),
    route: cleanString(row.route).slice(0, 130),
    currentLocation: cleanString(row.currentLocation),
    finalDepot: cleanString(row.finalDepot),
    finalDepotTime: cleanString(row.finalDepotTime),
    stationStablingTime: cleanString(row.stationStablingTime),
    isInventory: Boolean(row.isInventory),
    isIdle: Boolean(row.isIdle)
  }));

  const comparison = comparePlanWithExisting(plan, existingPlan);
  const previousFormationCount = Number(comparison.previousFormationCount || 0);
  const requiresConfirmation = Boolean(comparison.hasExisting && previousFormationCount >= 8
    && formationSet.size < Math.ceil(previousFormationCount * 0.7));
  if (requiresConfirmation) {
    warnings.push(`기존 ${previousFormationCount}개 편성 중 ${formationSet.size}개만 인식했습니다. 요일 시트나 표 범위가 잘못 선택되었을 수 있으므로 저장 전에 반드시 확인해 주세요.`);
  }
  const validationStatus = blockingIssues.length ? 'blocked' : (warnings.length ? 'warning' : 'ready');
  return {
    planType: plan.planType,
    planTypeName: PLAN_TYPE_NAMES[plan.planType] || '편성표',
    date: plan.date,
    sourceFile: plan.sourceFile,
    sourceSheet: plan.sourceSheet,
    selectedWeekday: plan.selectedWeekday || '',
    hasWeekdaySheets: Boolean(plan.hasWeekdaySheets),
    workbookSheets: plan.workbookSheets || [],
    headerBlockCount: Number(plan.headerBlockCount || 0),
    depotColorLegendCount: Number(plan.depotColorLegendCount || 0),
    colorMappedRowCount,
    stationStablingCount,
    physicalDepotCount,
    filenameDate,
    rowCount: rows.length,
    uniqueFormationCount: formationSet.size,
    operatingCount,
    stabledCount,
    inventoryCount,
    missingFormationCount,
    missingRouteCount,
    missingDepotTimeCount,
    validationStatus,
    requiresConfirmation,
    blockingIssues,
    warnings,
    comparison,
    depotSummary: [...depotCounts.entries()].map(([depot, count]) => ({ depot, count })),
    samples
  };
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
  const filterPlans = (plans) => plans.filter((plan) => !planType || plan.planType === planType);
  if (!storageConfigured()) {
    const fallback = filterPlans(fallbackPlans);
    fallback.storageWarning = 'Supabase 연결이 설정되지 않아 내장 예시 데이터만 표시하고 있습니다. 실제 업로드 편성표가 아닐 수 있습니다.';
    return fallback;
  }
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
    // Once Supabase is reachable, it is authoritative. Do not backfill a
    // missing KTX/Eum date from the bundled legacy sample JSON.
    const result = filterPlans(storedPlans);
    result.storageWarning = '';
    return result;
  } catch (error) {
    // When Supabase is configured but unavailable, never silently serve bundled
    // sample plans as if they were the user's current operational schedule.
    // An empty result plus a visible warning is safer than stale depot data.
    console.error('편성표 저장소 조회 오류:', error.message);
    const unavailable = [];
    unavailable.storageWarning = `Supabase에서 편성표를 읽지 못했습니다. 오래된 예시 데이터를 대신 표시하지 않았습니다. 연결 상태를 확인해 주세요. (${error.message})`;
    return unavailable;
  }
}

function normalizedPlanRow(row, planType = 'ktx') {
  const formation = cleanString(row.formation || row.formationNumber);
  const formationNumbers = Array.isArray(row.formationNumbers) && row.formationNumbers.length
    ? row.formationNumbers.map((value) => String(value).replace(/^0+(?=\d)/, ''))
    : setNumbersFromCell(formation);
  const route = compactRepeatedRoute(row.route);
  const parsedTrainNumbers = extractTrainNumbers(route);
  const depotDescriptor = row.finalDepot ? parseDepotDescriptor(row.finalDepot, row.arrivalStation, planType) : { depot: '', note: '', time: '' };
  const existingLocation = row.currentLocation ? (canonicalDepotName(row.currentLocation) || row.currentLocation) : '';
  const routeTail = route.split(/\s*(?:→|➜|⇒)\s*/).map(cleanString).filter(Boolean).at(-1) || '';
  const stationLocation = [depotDescriptor.depot, existingLocation, routeTail]
    .map((value) => isStationStablingLocation(value) ? canonicalDepotName(value) : '')
    .find(Boolean) || '';
  const hasOperation = !row.isInventory && Boolean(parsedTrainNumbers.primaryTrainNos.length || parsedTrainNumbers.secondaryTrainNos.length || (row.primaryTrainNos || []).length || (row.secondaryTrainNos || []).length);
  const finalDepot = stationLocation ? '' : (depotDescriptor.depot || '');
  const finalDepotTime = stationLocation ? '' : (row.finalDepotTime || depotDescriptor.time || '');
  const arrivalMinutes = clockMinutes(row.arrivalTime);
  const entryMinutes = clockMinutes(finalDepotTime);
  return {
    ...row,
    formation,
    formationNumber: cleanString(row.formationNumber),
    formationNumbers,
    route,
    finalDepot,
    finalDepotTime,
    finalDepotNote: mergeDetailNotes(row.finalDepotNote, depotDescriptor.note),
    finalDepotNextDay: !stationLocation && (row.finalDepotNextDay || (arrivalMinutes !== null && entryMinutes !== null && entryMinutes < arrivalMinutes)),
    currentLocation: hasOperation && isStationStablingLocation(existingLocation) ? '' : (hasOperation ? existingLocation : (stationLocation || existingLocation)),
    finalStationLocation: hasOperation ? (row.finalStationLocation || stationLocation) : '',
    locationNote: flattenDepotText(row.locationNote || ''),
    primaryTrainNos: parsedTrainNumbers.primaryTrainNos.length
      ? parsedTrainNumbers.primaryTrainNos
      : (Array.isArray(row.primaryTrainNos) ? row.primaryTrainNos.map(String) : []),
    secondaryTrainNos: parsedTrainNumbers.secondaryTrainNos.length
      ? parsedTrainNumbers.secondaryTrainNos
      : (Array.isArray(row.secondaryTrainNos) ? row.secondaryTrainNos.map(String) : []),
    routeLocations: Array.isArray(row.routeLocations) ? row.routeLocations.map(String) : []
  };
}

async function getFormationInfo(trainNo, date) {
  const plans = await loadPlansForDate(date);
  if (!plans.length) {
    return { status: 'unregistered', date, message: '이 날짜에 등록된 편성표가 없습니다.', storageWarning: plans.storageWarning || '' };
  }
  const groups = [];
  for (const plan of plans) {
    const rows = (plan.rows || []).map((row) => normalizedPlanRow(row, plan.planType || 'ktx'));
    const directMatches = rows.filter((row) => !row.isInventory && row.primaryTrainNos.includes(trainNo));
    const linkedMatches = rows.filter((row) => !row.isInventory && row.secondaryTrainNos.includes(trainNo) && !row.primaryTrainNos.includes(trainNo));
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
  if (!groups.length) return { status: 'not-found', date, message: '등록된 편성표에서 해당 열차번호를 찾지 못했습니다.', storageWarning: plans.storageWarning || '' };
  return {
    status: groups.some((group) => group.matchType === 'direct') ? 'matched' : 'linked',
    date,
    groups,
    storageWarning: plans.storageWarning || ''
  };
}

function canonicalFormationNumber(formation, planType) {
  const value = cleanString(formation).replace(/^0+(?=\d)/, '');
  if (planType === 'eum' && /^5\d{2}$/.test(value) && Number(value) >= 501) {
    return String(Number(value) - 500);
  }
  return value;
}

async function getFormationSearchResults(formation, date, planType) {
  const plans = await loadPlansForDate(date, planType);
  if (!plans.length) return { status: 'unregistered', date, formation, planType, matches: [], storageWarning: plans.storageWarning || '' };
  const internalFormation = canonicalFormationNumber(formation, planType);
  const searchNumbers = new Set([String(formation), internalFormation]);
  const matches = [];
  for (const plan of plans) {
    for (const rawRow of plan.rows || []) {
      const row = normalizedPlanRow(rawRow, plan.planType || planType || 'ktx');
      if (!row.formationNumbers.some((number) => searchNumbers.has(String(number)))) continue;
      matches.push({
        ...row,
        planType: plan.planType || planType || 'ktx',
        planTypeName: PLAN_TYPE_NAMES[plan.planType || planType || 'ktx'] || '편성표',
        planTitle: plan.title,
        date,
        displayFormationNumber: row.isInventory && planType === 'ktx' ? row.formation : formation,
        internalFormationNumber: row.formationNumber || (row.formationNumbers.length === 1 ? row.formationNumbers[0] : '')
      });
    }
  }
  const hasOperatingRows = matches.some((row) => !row.isInventory && (row.primaryTrainNos.length || row.secondaryTrainNos.length));
  const hasLocationOnlyRows = matches.some((row) => row.isInventory || row.isIdle || row.currentLocation);
  return {
    status: matches.length ? (hasOperatingRows ? 'matched' : (hasLocationOnlyRows ? 'stabled' : 'matched')) : 'not-found',
    date,
    formation,
    planType,
    matches,
    operatingCount: matches.filter((row) => !row.isInventory && (row.primaryTrainNos.length || row.secondaryTrainNos.length)).length,
    locationCount: matches.filter((row) => row.isInventory || row.isIdle || row.currentLocation).length,
    storageWarning: plans.storageWarning || ''
  };
}

function isMaintenanceStatusRow(row) {
  if (row.inventoryStatus === 'maintenance') return true;
  const text = [row.dia, row.section, row.locationNote, row.finalDepotNote].map(cleanString).join(' ');
  return /(검수|정비|삭정|차축|모터불량|충당|RBO|ES(?:\b|\s|\()|MI(?:\b|\s|~)|LI(?:\b|\s|~)|GI(?:\b|\s|~)|TBO|SWT|FGI|R\/C)/i.test(text);
}

function depotDisplayFormation(row, planType) {
  if (row.isInventory && planType === 'ktx' && row.formation) return String(row.formation);
  const internal = row.formationNumber || (row.formationNumbers || [])[0] || row.formation || '';
  if (planType === 'eum' && /^\d{1,2}$/.test(String(internal))) return String(Number(internal) + 500);
  if (row.isInventory && row.formation) return String(row.formation);
  return String(internal || '');
}

async function getDepotStatus(date) {
  const plans = await loadPlansForDate(date);
  const depots = new Map();
  const totals = { base: 0, station: 0, arrivals: 0, unknown: 0 };
  const ensure = (name) => {
    const depot = cleanString(name) || '정보 미확인';
    if (!depots.has(depot)) depots.set(depot, { depot, base: [], station: [], arrivals: [], unknown: [] });
    return depots.get(depot);
  };

  for (const plan of plans) {
    const planType = plan.planType || 'ktx';
    for (const rawRow of plan.rows || []) {
      const row = normalizedPlanRow(rawRow, planType);
      const formation = depotDisplayFormation(row, planType);
      const note = mergeDetailNotes(row.locationNote, row.finalDepotNote);
      const item = {
        formation,
        formationQuery: String((row.formationNumbers || [])[0] || (row.formationNumber && /^\d{1,4}$/.test(String(row.formationNumber)) ? row.formationNumber : '') || (String(formation).match(/\d{1,4}/)?.[0] || '')),
        planType,
        dia: row.dia || '',
        note,
        sourceRow: row.sourceRow || null,
        station: row.arrivalStation || row.destination || '',
        arrivalTime: row.arrivalTime || '',
        stationStablingTime: row.stationStablingTime || '',
        depotTime: row.finalDepotTime || '',
        nextDay: Boolean(row.finalDepotNextDay),
        departureTime: row.departureTime || '',
        departureStation: row.departureStation || row.origin || '',
        trainNumbers: (row.primaryTrainNos || []).map(String)
      };
      const hasOperation = !row.isInventory && ((row.primaryTrainNos || []).length || (row.secondaryTrainNos || []).length);
      const currentLocation = cleanString(row.currentLocation ? canonicalDepotName(row.currentLocation) : '');
      const finalLocation = cleanString(row.finalDepot ? canonicalDepotName(row.finalDepot) : '');
      const routeTail = cleanString(String(row.route || '').split(/\s*(?:→|➜|⇒)\s*/).map(cleanString).filter(Boolean).at(-1) || '');
      const routeStationCandidates = [
        ...(Array.isArray(row.routeLocations) ? row.routeLocations.map(canonicalDepotName) : []),
        routeTail
      ].filter(isStationStablingLocation);
      const routeStationLocation = routeStationCandidates.length ? canonicalDepotName(routeStationCandidates.at(-1)) : '';
      // An explicit final destination such as 강릉주박 or 청량리비대 is
      // stronger than a generic current-location field. Keep station stabling
      // out of physical-depot categories even if another parsed field contains
      // a depot-like value.
      const stationLocation = row.finalStationLocation || (isStationStablingLocation(finalLocation)
        ? finalLocation
        : (isStationStablingLocation(currentLocation)
          ? currentLocation
          : routeStationLocation));
      const location = stationLocation || currentLocation || finalLocation || routeStationLocation;

      // Station labels (주박/비대) are never treated as physical depot entries.
      if (stationLocation) {
        const group = ensure(stationLocation);
        group.station.push({ ...item, location: stationLocation, planned: Boolean(hasOperation) });
        continue;
      }

      // An operating row with an explicit final depot is an arrival plan even
      // when an older parsed record also contains a generic currentLocation.
      if (hasOperation && finalLocation && isPhysicalDepotLocation(finalLocation)) {
        const group = ensure(finalLocation);
        group.arrivals.push({ ...item, location: finalLocation });
        continue;
      }

      if (currentLocation) {
        if (isPhysicalDepotLocation(currentLocation)) {
          const group = ensure(currentLocation);
          group.base.push({ ...item, location: currentLocation, reason: note });
        } else {
          const group = ensure('정보 미확인');
          group.unknown.push({ ...item, location: currentLocation, reason: '장소 유형을 확인할 수 없습니다.' });
        }
        continue;
      }

      if (finalLocation && isPhysicalDepotLocation(finalLocation)) {
        const group = ensure(finalLocation);
        group.base.push({ ...item, location: finalLocation, reason: note });
        continue;
      }

      // Operational rows without a known final location are visible as unknown,
      // but they are not presented as an operating-status category.
      if (row.isInventory || row.isIdle || hasOperation) {
        const group = ensure('정보 미확인');
        const reason = !finalLocation && hasOperation
          ? '최종 기지 또는 주박 장소 미기재'
          : '기지·주박 위치 확인 필요';
        group.unknown.push({ ...item, location: '정보 미확인', reason: note || reason });
      }
    }
  }

  const uniqueBy = (items, keyFn) => items.filter((item, index, list) => list.findIndex((other) => keyFn(other) === keyFn(item)) === index);
  const result = [...depots.values()].map((group) => {
    group.base = uniqueBy(group.base, (item) => `${item.planType}|${item.formation}|${item.location}|${item.note}`);
    group.station = uniqueBy(group.station, (item) => `${item.planType}|${item.formation}|${item.location}|${item.arrivalTime}|${item.station}|${item.note}`);
    group.arrivals = uniqueBy(group.arrivals, (item) => `${item.planType}|${item.formation}|${item.location}|${item.depotTime}|${item.arrivalTime}|${item.station}`);
    group.unknown = uniqueBy(group.unknown, (item) => `${item.planType}|${item.formation}|${item.reason}|${item.arrivalTime}`);
    totals.base += group.base.length;
    totals.station += group.station.length;
    totals.arrivals += group.arrivals.length;
    totals.unknown += group.unknown.length;
    return group;
  }).sort((a, b) => a.depot.localeCompare(b.depot, 'ko'));

  return {
    date,
    depots: result,
    summary: totals,
    stabledCount: totals.base + totals.station,
    baseCount: totals.base,
    stationCount: totals.station,
    arrivalCount: totals.arrivals,
    unknownCount: totals.unknown,
    depotCount: result.length,
    storageConfigured: storageConfigured(),
    storageWarning: plans.storageWarning || ''
  };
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

async function parsePlanFromRequest(req) {
  const parsed = await parseMultipart(req);
  const planType = cleanString(parsed.fields.planType).toLowerCase();
  const planDate = cleanString(parsed.fields.planDate);
  const title = cleanString(parsed.fields.title);
  if (!['ktx', 'eum'].includes(planType)) throw new Error('편성표 종류를 KTX 또는 KTX-이음으로 선택해 주세요.');
  if (!validateIsoDate(planDate)) throw new Error('편성표 기준 날짜를 올바르게 선택해 주세요.');
  const extension = path.extname(parsed.file.filename).toLowerCase();
  if (!['.xlsx', '.xlsm'].includes(extension)) throw new Error('Excel 통합 문서(.xlsx, .xlsm)만 업로드할 수 있습니다.');
  const plan = await parseWorkbook(parsed.file.buffer, planType, planDate, parsed.file.filename, title);
  return { plan, planType, confirmedLargeChange: parsed.fields.confirmLargeChange === 'true' };
}

async function getExistingPlan(planType, planDate) {
  const query = new URLSearchParams({
    select: 'id,plan_type,plan_date,title,source_file,row_count,rows,uploaded_at',
    plan_type: `eq.${planType}`, plan_date: `eq.${planDate}`, limit: '1'
  });
  const rows = await supabaseRequest(`${SUPABASE_TABLE}?${query.toString()}`);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function archivePlanVersion(plan, reason = 'replaced') {
  if (!plan) return false;
  await supabaseRequest('formation_plan_versions', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      plan_type: plan.plan_type,
      plan_date: plan.plan_date,
      title: plan.title || '편성표',
      source_file: plan.source_file || '',
      row_count: Number(plan.row_count || (Array.isArray(plan.rows) ? plan.rows.length : 0)),
      rows: Array.isArray(plan.rows) ? plan.rows : [],
      original_uploaded_at: plan.uploaded_at || null,
      reason
    })
  });
  return true;
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('요청 데이터가 너무 큽니다.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('요청 JSON 형식이 올바르지 않습니다.')); }
    });
    req.on('error', reject);
  });
}

function prunePendingPlanPreviews() {
  const now = Date.now();
  for (const [token, entry] of pendingPlanPreviews) {
    if (!entry || entry.expiresAt <= now) pendingPlanPreviews.delete(token);
  }
  while (pendingPlanPreviews.size >= PREVIEW_TOKEN_MAX_ITEMS) {
    const oldest = pendingPlanPreviews.keys().next().value;
    if (!oldest) break;
    pendingPlanPreviews.delete(oldest);
  }
}

function cachePendingPlanPreview(plan, planType, preview) {
  prunePendingPlanPreviews();
  const token = randomUUID();
  pendingPlanPreviews.set(token, {
    plan,
    planType,
    date: plan.date,
    requiresConfirmation: Boolean(preview.requiresConfirmation),
    expiresAt: Date.now() + PREVIEW_TOKEN_TTL_MS
  });
  return token;
}

async function handleFormationPlanPreview(req, res) {
  let parsed;
  try { parsed = await parsePlanFromRequest(req); }
  catch (error) { return sendJson(res, 422, { error: error.message || '엑셀 편성표를 분석하지 못했습니다.' }); }
  let existing = null;
  const previewWarnings = [];
  if (storageConfigured()) {
    try { existing = await getExistingPlan(parsed.planType, parsed.plan.date); }
    catch (error) { previewWarnings.push(`기존 저장본 비교를 완료하지 못했습니다: ${error.message}`); }
  }
  const preview = previewSummary(parsed.plan, existing);
  if (previewWarnings.length) preview.warnings.push(...previewWarnings);
  const previewToken = preview.blockingIssues.length ? '' : cachePendingPlanPreview(parsed.plan, parsed.planType, preview);
  return sendJson(res, 200, { ok: true, preview, previewToken, previewExpiresInSeconds: PREVIEW_TOKEN_TTL_MS / 1000 });
}

async function handleFormationPlanUpload(req, res) {
  let parsed;
  const requestContentType = String(req.headers['content-type'] || '').toLowerCase();
  if (requestContentType.includes('application/json')) {
    let body;
    try { body = await readJsonBody(req, 32 * 1024); }
    catch (error) { return sendJson(res, 400, { error: error.message || '저장 요청을 읽지 못했습니다.' }); }
    prunePendingPlanPreviews();
    const previewToken = cleanString(body.previewToken);
    const cached = pendingPlanPreviews.get(previewToken);
    if (!cached) {
      return sendJson(res, 410, { error: '미리보기 결과가 만료되었거나 서버가 재시작되었습니다. 엑셀을 다시 미리보기한 뒤 저장해 주세요.' });
    }
    if (cleanString(body.planType) !== cached.planType || cleanString(body.planDate) !== cached.date) {
      return sendJson(res, 400, { error: '미리보기한 편성표 종류 또는 날짜가 변경되었습니다. 다시 미리보기를 실행해 주세요.' });
    }
    parsed = {
      plan: cached.plan,
      planType: cached.planType,
      confirmedLargeChange: body.confirmLargeChange === true,
      previewToken
    };
  } else {
    // Backward compatibility for older open pages that still POST multipart data.
    try { parsed = await parsePlanFromRequest(req); }
    catch (error) { return sendJson(res, 422, { error: error.message || '엑셀 편성표를 분석하지 못했습니다.' }); }
  }
  const { plan, planType, confirmedLargeChange, previewToken } = parsed;
  if (!storageConfigured()) return sendJson(res, 503, { error: 'Supabase 저장소 설정이 아직 없습니다. Render 환경 변수 SUPABASE_URL과 SUPABASE_SERVICE_ROLE_KEY를 확인해 주세요.' });
  let historySaved = true;
  try {
    const existing = await getExistingPlan(plan.planType, plan.date);
    const validation = previewSummary(plan, existing);
    if (validation.blockingIssues.length) {
      return sendJson(res, 422, { error: `편성표 검증에 실패했습니다. ${validation.blockingIssues.join(' ')}`, preview: validation });
    }
    if (validation.requiresConfirmation && !confirmedLargeChange) {
      return sendJson(res, 409, { error: '기존 편성 수보다 인식된 편성 수가 크게 줄었습니다. 미리보기 내용을 확인하고 명시적으로 승인한 뒤 다시 저장해 주세요.', preview: validation });
    }
    if (existing) {
      try {
        await archivePlanVersion(existing, 'replaced');
      } catch (historyError) {
        console.error('기존 편성표 백업 실패로 덮어쓰기를 중단합니다:', historyError.message);
        return sendJson(res, 503, { error: `기존 편성표의 변경 이력을 안전하게 보관하지 못해 저장을 중단했습니다. Supabase의 formation_plan_versions 테이블과 권한을 확인해 주세요. (${historyError.message})` });
      }
    }
    const resource = `${SUPABASE_TABLE}?on_conflict=plan_type%2Cplan_date`;
    const saved = await supabaseRequest(resource, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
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
    if (previewToken) pendingPlanPreviews.delete(previewToken);
    const preview = previewSummary(plan);
    return sendJson(res, 200, {
      ok: true,
      message: `${PLAN_TYPE_NAMES[planType]} 편성표 ${plan.rows.length}행을 저장했습니다. (${plan.sourceSheet} 시트)`,
      historySaved,
      historyWarning: historySaved ? '' : '편성표는 저장했지만 변경 이력 테이블이 없어 이전 버전은 보관하지 못했습니다. supabase-upgrade-v2.sql을 실행하면 변경 이력 기능을 사용할 수 있습니다.',
      preview,
      savedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('편성표 저장 오류:', error.message);
    return sendJson(res, 502, { error: error.message });
  }
}

async function handleFormationPlanHistory(req, res, requestUrl) {
  const planType = cleanString(requestUrl.searchParams.get('planType')).toLowerCase();
  const planDate = cleanString(requestUrl.searchParams.get('date'));
  if (!['ktx', 'eum'].includes(planType) || !validateIsoDate(planDate)) {
    return sendJson(res, 400, { error: '편성표 종류와 날짜를 확인해 주세요.' });
  }
  try {
    const query = new URLSearchParams({
      select: 'id,plan_type,plan_date,title,source_file,row_count,original_uploaded_at,archived_at,reason',
      plan_type: `eq.${planType}`, plan_date: `eq.${planDate}`, order: 'archived_at.desc', limit: '20'
    });
    const versions = await supabaseRequest(`formation_plan_versions?${query.toString()}`);
    return sendJson(res, 200, { ok: true, versions: Array.isArray(versions) ? versions : [] });
  } catch (error) {
    return sendJson(res, 503, { error: '변경 이력 기능을 사용하려면 Supabase에서 supabase-upgrade-v2.sql을 먼저 실행해 주세요.' });
  }
}

async function handleFormationPlanRestore(req, res) {
  let payload;
  try { payload = await readJsonBody(req); }
  catch (error) { return sendJson(res, 400, { error: error.message }); }
  const id = cleanString(payload.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return sendJson(res, 400, { error: '복구할 이력 ID가 올바르지 않습니다.' });
  try {
    const versions = await supabaseRequest(`formation_plan_versions?${new URLSearchParams({ select: '*', id: `eq.${id}`, limit: '1' }).toString()}`);
    const version = Array.isArray(versions) ? versions[0] : null;
    if (!version) return sendJson(res, 404, { error: '선택한 이전 편성표를 찾지 못했습니다.' });
    const current = await getExistingPlan(version.plan_type, version.plan_date);
    if (current) {
      try { await archivePlanVersion(current, 'before_restore'); }
      catch (error) {
        return sendJson(res, 503, { error: `현재 편성표를 백업하지 못해 복구를 중단했습니다. 기존 데이터 보호를 위해 복구를 진행하지 않았습니다. (${error.message})` });
      }
    }
    const saved = await supabaseRequest(`${SUPABASE_TABLE}?on_conflict=plan_type%2Cplan_date`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify({
        plan_type: version.plan_type,
        plan_date: version.plan_date,
        title: version.title,
        source_file: version.source_file,
        row_count: version.row_count,
        rows: version.rows,
        uploaded_at: new Date().toISOString()
      })
    });
    return sendJson(res, 200, { ok: true, message: `${PLAN_TYPE_NAMES[version.plan_type]} ${version.plan_date} 편성표를 이전 버전으로 복구했습니다.`, plan: Array.isArray(saved) ? saved[0] : null });
  } catch (error) {
    return sendJson(res, 503, { error: `편성표 복구에 실패했습니다. 변경 이력 SQL 실행 여부를 확인해 주세요. (${error.message})` });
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
    if (!storageConfigured()) return sendJson(res, 200, { ok: true, storageConfigured: false, storageReachable: false, publicUploadEnabled: true });
    try {
      await supabaseRequest(`${SUPABASE_TABLE}?select=plan_date&limit=1`);
      return sendJson(res, 200, { ok: true, storageConfigured: true, storageReachable: true, publicUploadEnabled: true });
    } catch (error) {
      return sendJson(res, 200, { ok: true, storageConfigured: true, storageReachable: false, storageMessage: error.message, publicUploadEnabled: true });
    }
  }
  if (req.method === 'GET' && requestUrl.pathname === '/api/search') return handleSearch(req, res, requestUrl);
  if (req.method === 'GET' && requestUrl.pathname === '/api/formation-search') return handleFormationSearch(req, res, requestUrl);
  if (req.method === 'GET' && requestUrl.pathname === '/api/depot-status') {
    const date = (requestUrl.searchParams.get('date') || '').trim();
    if (!validateIsoDate(date)) return sendJson(res, 400, { error: '조회 날짜를 확인해 주세요.' });
    try { return sendJson(res, 200, await getDepotStatus(date)); }
    catch (error) { return sendJson(res, 502, { error: error.message }); }
  }
  if (req.method === 'GET' && requestUrl.pathname === '/api/formation-plan-history') return handleFormationPlanHistory(req, res, requestUrl);
  if (req.method === 'POST' && requestUrl.pathname === '/api/formation-plan-restore') return handleFormationPlanRestore(req, res);
  if (req.method === 'POST' && requestUrl.pathname === '/api/formation-plans/preview') return handleFormationPlanPreview(req, res);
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
