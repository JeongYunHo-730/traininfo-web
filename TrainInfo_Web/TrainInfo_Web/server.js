'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const KORAIL_ENDPOINT = 'https://www.korail.com/classes/com.korail.mobile.trainsInfo.TrainSchedule';
const FORMATION_PLANS_PATH = path.join(PUBLIC_DIR, 'formation-plans.json');
const FORMATION_PLANS = JSON.parse(fs.readFileSync(FORMATION_PLANS_PATH, 'utf8'));


function getFormationInfo(trainNo, date) {
  const isoDate = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const plan = FORMATION_PLANS.find((item) => item.date === isoDate);

  if (!plan) {
    return {
      status: 'unregistered',
      date: isoDate,
      message: '이 날짜의 편성표는 아직 등록되어 있지 않습니다.'
    };
  }

  const directMatches = plan.rows.filter((row) => row.primaryTrainNos.includes(trainNo));
  const linkedMatches = plan.rows.filter((row) =>
    row.secondaryTrainNos.includes(trainNo) && !row.primaryTrainNos.includes(trainNo)
  );
  const selected = directMatches.length ? directMatches : linkedMatches;

  const matches = selected.map((row) => ({
    dia: row.dia,
    formation: row.formation,
    formationNumber: row.formationNumber,
    origin: row.origin,
    destination: row.destination,
    route: row.route,
    section: row.section,
    sourceRow: row.sourceRow
  }));

  if (directMatches.length) {
    return {
      status: 'matched',
      date: isoDate,
      planTitle: plan.title,
      matchType: 'direct',
      matches
    };
  }

  if (linkedMatches.length) {
    return {
      status: 'linked',
      date: isoDate,
      planTitle: plan.title,
      matchType: 'parenthetical',
      matches
    };
  }

  return {
    status: 'not-found',
    date: isoDate,
    planTitle: plan.title,
    message: '등록된 편성표에서 해당 열차번호를 찾지 못했습니다.'
  };
}

const TRAIN_TYPES = {
  '00': 'KTX', '01': '새마을호', '02': '무궁화호', '03': '통근열차',
  '04': '누리로', '05': '혼합열차', '06': '소화물', '07': 'KTX-산천',
  '08': 'ITX-새마을', '09': 'ITX-청춘', '10': 'KTX-산천', '11': '건설새마을호',
  '12': '건설무궁화호', '14': '건설비둘기호', '15': 'ITX-청춘', '17': 'SRT',
  '18': 'ITX-마음', '19': 'KTX-청룡', '21': '화물열차', '22': '근거리',
  '31': '건설화물열차', '41': '공사', '42': '단행', '43': '시운전'
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(payload));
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

  if (!/^\d{1,6}$/.test(trainNo)) {
    return sendJson(res, 400, { error: '열차 번호를 숫자로 입력해 주세요.' });
  }
  if (!/^\d{8}$/.test(date)) {
    return sendJson(res, 400, { error: '조회 날짜 형식이 올바르지 않습니다.' });
  }
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6));
  const day = Number(date.slice(6, 8));
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (parsedDate.getUTCFullYear() !== year || parsedDate.getUTCMonth() !== month - 1 || parsedDate.getUTCDate() !== day) {
    return sendJson(res, 400, { error: '실제 달력에 존재하는 날짜를 선택해 주세요.' });
  }

  const upstreamUrl = new URL(KORAIL_ENDPOINT);
  upstreamUrl.search = new URLSearchParams({
    txtRunDt: date,
    txtTrnNo: trainNo,
    txtTrnGpCd: '101',
    Device: 'BH',
    Version: '999999999'
  }).toString();

  let upstreamResponse;
  let data;
  try {
    upstreamResponse = await fetch(upstreamUrl, {
      method: 'GET',
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.korail.com/'
      },
      signal: AbortSignal.timeout(15000)
    });
    if (!upstreamResponse.ok) {
      return sendJson(res, 502, { error: `코레일 서버가 요청을 처리하지 않았습니다. (HTTP ${upstreamResponse.status})` });
    }
    data = await upstreamResponse.json();
  } catch (error) {
    const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return sendJson(res, 502, {
      error: timedOut
        ? '코레일 서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.'
        : '코레일 서버에 연결하거나 응답을 읽지 못했습니다. 서버 주소 또는 응답 형식이 변경되었을 수 있습니다.'
    });
  }

  if (!data || typeof data !== 'object') {
    return sendJson(res, 502, { error: '코레일 서버에서 예상하지 못한 응답을 받았습니다.' });
  }

  const result = String(data.strResult ?? '');
  const message = String(data.h_msg_txt ?? '');
  if (result === 'FAIL' && message && message !== '필수입력항목에러') {
    return sendJson(res, 404, { error: message });
  }

  const rawStops = data.time_infos && data.time_infos.time_info;
  if (!Array.isArray(rawStops)) {
    return sendJson(res, 404, { error: message || '해당 열차의 운행 정보를 찾지 못했습니다.' });
  }

  const trainTypeCode = String(data.h_trn_clsf_cd ?? '');
  const stops = rawStops.map((stop) => {
    const delay = toDelay(stop.h_act_arv_dlay_tnum);
    return {
      station: String(stop.h_stop_rs_stn_nm ?? ''),
      arrival: formatTime(stop.h_arv_tm),
      departure: formatTime(stop.h_dpt_tm),
      delayMinutes: delay
    };
  });

  return sendJson(res, 200, {
    trainNo,
    date,
    trainType: TRAIN_TYPES[trainTypeCode] || '열차',
    formation: getFormationInfo(trainNo, date),
    stops
  });
}

function serveStatic(res, pathname) {
  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(requestedPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const filePath = path.resolve(PUBLIC_DIR, `.${decodedPath}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (error, contents) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    });
    res.end(contents);
  });
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && requestUrl.pathname === '/api/search') {
    await handleSearch(req, res, requestUrl);
    return;
  }
  if (req.method === 'GET' && requestUrl.pathname === '/api/formation') {
    const trainNo = (requestUrl.searchParams.get('trainNo') || '').trim();
    const date = (requestUrl.searchParams.get('date') || '').trim();
    if (!/^\d{1,6}$/.test(trainNo) || !/^\d{8}$/.test(date)) {
      return sendJson(res, 400, { error: '열차번호와 날짜를 올바르게 입력해 주세요.' });
    }
    return sendJson(res, 200, getFormationInfo(trainNo, date));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Allow': 'GET, HEAD' });
    return res.end('Method Not Allowed');
  }
  serveStatic(res, requestUrl.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`TrainInfo Web is running at http://localhost:${PORT}`);
});
