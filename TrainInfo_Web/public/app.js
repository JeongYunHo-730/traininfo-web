'use strict';

const root = document.documentElement;
const form = document.getElementById('searchForm');
const trainNoInput = document.getElementById('trainNo');
const dateInput = document.getElementById('runDate');
const submitButton = document.getElementById('submitButton');
const submitText = document.getElementById('submitText');
const errorBox = document.getElementById('errorBox');
const results = document.getElementById('results');
const themeToggle = document.getElementById('themeToggle');
const historyList = document.getElementById('historyList');
const historyCount = document.getElementById('historyCount');
const historyEmpty = document.getElementById('historyEmpty');
const clearHistoryButton = document.getElementById('clearHistoryButton');
const historyStatus = document.getElementById('historyStatus');
const HISTORY_KEY = 'traininfo-search-history';
const HISTORY_LIMIT = 20;
let searchHistory = loadSearchHistory();

function localDateValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

dateInput.value = localDateValue();

const savedTheme = localStorage.getItem('traininfo-theme');
if (savedTheme === 'dark' || (!savedTheme && window.matchMedia?.('(prefers-color-scheme: dark)').matches)) {
  root.dataset.theme = 'dark';
}

themeToggle.addEventListener('click', () => {
  const nextTheme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  if (nextTheme === 'dark') root.dataset.theme = 'dark';
  else delete root.dataset.theme;
  localStorage.setItem('traininfo-theme', nextTheme);
  document.querySelector('meta[name="theme-color"]').content = nextTheme === 'dark' ? '#101722' : '#f3f6fb';
});

function loadSearchHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((item) => item && /^\d{1,6}$/.test(String(item.trainNo)) && /^\d{8}$/.test(String(item.date)))
      .slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function saveSearchHistory() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(searchHistory));
    historyStatus.textContent = '';
    return true;
  } catch {
    historyStatus.textContent = '이 브라우저에서는 검색기록을 저장할 수 없습니다.';
    return false;
  }
}

function formatHistoryDate(yyyymmdd) {
  return `${yyyymmdd.slice(0, 4)}.${yyyymmdd.slice(4, 6)}.${yyyymmdd.slice(6, 8)}`;
}

function formatHistoryTime(timestamp) {
  const date = new Date(Number(timestamp));
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString('ko-KR', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  });
}

function renderSearchHistory() {
  historyList.replaceChildren();
  historyCount.textContent = `${searchHistory.length}건`;
  historyEmpty.hidden = searchHistory.length > 0;
  clearHistoryButton.disabled = searchHistory.length === 0;

  searchHistory.forEach((item, index) => {
    const row = document.createElement('li');
    row.className = 'history-item';

    const retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.className = 'history-retry';
    retryButton.dataset.historyAction = 'search';
    retryButton.dataset.index = String(index);
    retryButton.setAttribute('aria-label', `${item.trainNo}번 열차 ${formatHistoryDate(item.date)} 다시 조회`);

    const title = document.createElement('span');
    title.className = 'history-train';
    title.textContent = `${item.trainNo}번 열차`;

    const date = document.createElement('span');
    date.className = 'history-date';
    date.textContent = formatHistoryDate(item.date);

    const searchedAt = document.createElement('span');
    searchedAt.className = 'history-searched-at';
    searchedAt.textContent = item.searchedAt ? `조회 ${formatHistoryTime(item.searchedAt)}` : '최근 조회';

    const text = document.createElement('span');
    text.className = 'history-text';
    text.append(title, date, searchedAt);

    const retryLabel = document.createElement('span');
    retryLabel.className = 'history-retry-label';
    retryLabel.textContent = '다시 조회';
    const arrow = document.createElement('span');
    arrow.className = 'history-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '›';
    retryButton.append(text, retryLabel, arrow);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'history-remove';
    removeButton.dataset.historyAction = 'remove';
    removeButton.dataset.index = String(index);
    removeButton.setAttribute('aria-label', `${item.trainNo}번 열차 검색기록 삭제`);
    removeButton.textContent = '×';

    row.append(retryButton, removeButton);
    historyList.appendChild(row);
  });
}

function addSearchHistory(trainNo, date) {
  searchHistory = searchHistory.filter((item) => !(item.trainNo === trainNo && item.date === date));
  searchHistory.unshift({ trainNo, date, searchedAt: Date.now() });
  searchHistory = searchHistory.slice(0, HISTORY_LIMIT);
  saveSearchHistory();
  renderSearchHistory();
}

historyList.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-history-action]');
  if (!button) return;

  const index = Number(button.dataset.index);
  if (!Number.isInteger(index) || index < 0 || index >= searchHistory.length) return;

  if (button.dataset.historyAction === 'remove') {
    searchHistory.splice(index, 1);
    saveSearchHistory();
    renderSearchHistory();
    return;
  }

  if (button.dataset.historyAction === 'search') {
    const item = searchHistory[index];
    trainNoInput.value = item.trainNo;
    dateInput.value = `${item.date.slice(0, 4)}-${item.date.slice(4, 6)}-${item.date.slice(6, 8)}`;
    form.requestSubmit();
  }
});

clearHistoryButton.addEventListener('click', () => {
  if (searchHistory.length === 0) return;
  if (!window.confirm('저장된 검색기록을 모두 삭제할까요?')) return;
  searchHistory = [];
  saveSearchHistory();
  renderSearchHistory();
});

renderSearchHistory();

function setLoading(loading) {
  submitButton.disabled = loading;
  submitText.textContent = loading ? '조회 중...' : '운행 정보 조회';
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function formatDate(yyyymmdd) {
  return `${yyyymmdd.slice(0, 4)}년 ${Number(yyyymmdd.slice(4, 6))}월 ${Number(yyyymmdd.slice(6, 8))}일`;
}


function formatFormationPlanDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  return match ? `${match[1]}.${match[2]}.${match[3]}` : '';
}

function renderFormationInfo(info, trainNo) {
  const panel = document.getElementById('formationPanel');
  const dateLabel = document.getElementById('formationPlanDate');
  const message = document.getElementById('formationMessage');
  const matches = document.getElementById('formationMatches');

  matches.replaceChildren();
  panel.hidden = false;
  dateLabel.textContent = info?.date ? formatFormationPlanDate(info.date) : '';

  if (!info || info.status === 'unregistered') {
    message.textContent = '이 날짜에 등록된 편성표가 없습니다. 현재 등록된 편성표는 2026.12.24 운용계획입니다.';
    return;
  }

  if (info.status === 'not-found') {
    message.textContent = `${trainNo}번 열차는 등록된 ${formatFormationPlanDate(info.date)} 편성표에서 찾지 못했습니다.`;
    return;
  }

  if (info.status === 'linked') {
    message.textContent = '이 열차번호는 행로의 괄호 안 연결번호에서만 확인됩니다. 아래 내용은 참고용 편성 정보입니다.';
  } else {
    message.textContent = '등록된 편성운용계획의 주 운행 행로에서 열차번호가 확인되었습니다.';
  }

  for (const item of info.matches || []) {
    const card = document.createElement('article');
    card.className = 'formation-item';

    const top = document.createElement('div');
    top.className = 'formation-item-top';

    const diaBlock = document.createElement('div');
    diaBlock.className = 'formation-dia-block';
    const diaLabel = document.createElement('span');
    diaLabel.className = 'formation-field-label';
    diaLabel.textContent = 'DIA';
    const diaValue = document.createElement('strong');
    diaValue.className = 'formation-dia';
    diaValue.textContent = item.dia || '-';
    diaBlock.append(diaLabel, diaValue);

    const setBlock = document.createElement('div');
    setBlock.className = 'formation-set-block';
    const setLabel = document.createElement('span');
    setLabel.className = 'formation-field-label';
    setLabel.textContent = '편성';
    const setValue = document.createElement('strong');
    setValue.className = 'formation-set';
    setValue.textContent = item.formationNumber ? `${item.formationNumber}편성` : (item.formation || '번호 미기재');
    setBlock.append(setLabel, setValue);

    top.append(diaBlock, setBlock);

    const routeMeta = document.createElement('p');
    routeMeta.className = 'formation-route-meta';
    routeMeta.textContent = item.section || '편성표 등록 정보';

    const route = document.createElement('p');
    route.className = 'formation-route';
    route.textContent = item.route ? `운행 행로: ${item.route}` : '운행 행로 정보 없음';

    card.append(top, routeMeta, route);
    matches.appendChild(card);
  }
}

function renderResults(data) {
  document.getElementById('resultTrainNo').textContent = data.trainNo;
  document.getElementById('resultType').textContent = data.trainType;
  document.getElementById('resultDate').textContent = formatDate(data.date);
  document.getElementById('stopCount').textContent = `${data.stops.length}개 정차역`;
  renderFormationInfo(data.formation, data.trainNo);

  const tbody = document.getElementById('stopRows');
  tbody.replaceChildren();

  for (const stop of data.stops) {
    const row = document.createElement('tr');
    const station = document.createElement('td');
    station.textContent = stop.station || '-';
    row.appendChild(station);

    for (const value of [stop.arrival, stop.departure]) {
      const cell = document.createElement('td');
      cell.textContent = value || '-';
      row.appendChild(cell);
    }

    const delayCell = document.createElement('td');
    const delay = stop.delayMinutes;
    delayCell.className = delay === null || delay === 0 ? 'delay no-delay' : 'delay';
    delayCell.textContent = delay === null || delay === 0 ? '-' : `${delay}분`;
    row.appendChild(delayCell);
    tbody.appendChild(row);
  }

  results.hidden = false;
  results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const trainNo = trainNoInput.value.trim();
  const runDate = dateInput.value;

  if (!/^\d{1,6}$/.test(trainNo)) {
    showError('열차 번호를 숫자로 입력해 주세요.');
    trainNoInput.focus();
    return;
  }
  if (!runDate) {
    showError('운행 날짜를 선택해 주세요.');
    dateInput.focus();
    return;
  }

  errorBox.hidden = true;
  results.hidden = true;
  setLoading(true);

  try {
    const date = runDate.replaceAll('-', '');
    const response = await fetch(`/api/search?trainNo=${encodeURIComponent(trainNo)}&date=${encodeURIComponent(date)}`, {
      headers: { 'Accept': 'application/json' }
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '열차 정보를 조회하지 못했습니다.');
    if (!Array.isArray(payload.stops) || payload.stops.length === 0) {
      throw new Error('조회된 정차역 정보가 없습니다.');
    }
    renderResults(payload);
    addSearchHistory(trainNo, date);
  } catch (error) {
    showError(error instanceof Error ? error.message : '알 수 없는 오류가 발생했습니다.');
  } finally {
    setLoading(false);
  }
});

if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js').catch(() => {});
  });
}
