'use strict';

const root = document.documentElement;
const form = document.getElementById('searchForm');
const searchValueInput = document.getElementById('searchValue');
const dateInput = document.getElementById('runDate');
const submitButton = document.getElementById('submitButton');
const submitText = document.getElementById('submitText');
const errorBox = document.getElementById('errorBox');
const results = document.getElementById('results');
const formationSearchResults = document.getElementById('formationSearchResults');
const formationInlineTrainDetails = document.getElementById('formationInlineTrainDetails');
const themeToggle = document.getElementById('themeToggle');
const historyList = document.getElementById('historyList');
const historyCount = document.getElementById('historyCount');
const historyEmpty = document.getElementById('historyEmpty');
const clearHistoryButton = document.getElementById('clearHistoryButton');
const historyStatus = document.getElementById('historyStatus');
const modeTrainNoButton = document.getElementById('modeTrainNo');
const modeFormationButton = document.getElementById('modeFormation');
const searchValueLabel = document.getElementById('searchValueLabel');
const planTypeField = document.getElementById('planTypeField');
const planTypeInput = document.getElementById('planType');
const formNote = document.getElementById('formNote');
const HISTORY_KEY = 'traininfo-search-history';
const HISTORY_LIMIT = 20;
let searchMode = 'trainNo';
let searchHistory = loadSearchHistory();
let lastFormationSearchData = null;

const uploadDateInput = document.getElementById('planUploadDate');
const uploadSetupStatus = document.getElementById('uploadSetupStatus');

function localDateValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

dateInput.value = localDateValue();
uploadDateInput.value = localDateValue();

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

function resetFormationInlineTrainDetails() {
  const nextToken = String((Number(formationInlineTrainDetails.dataset.requestToken) || 0) + 1);
  formationInlineTrainDetails.dataset.requestToken = nextToken;
  formationInlineTrainDetails.hidden = true;
  formationInlineTrainDetails.replaceChildren();
}

function loadSearchHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    return saved.map((item) => {
      if (!item || typeof item !== 'object') return null;
      const searchType = item.searchType || 'trainNo';
      const value = String(item.value ?? item.trainNo ?? '').trim();
      const date = String(item.date ?? '');
      if (!/^\d{1,6}$/.test(value) || !/^\d{8}$/.test(date)) return null;
      return { searchType, value, date, planType: item.planType || 'ktx', searchedAt: item.searchedAt || Date.now() };
    }).filter(Boolean).slice(0, HISTORY_LIMIT);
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
  return date.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

function planTypeName(type) {
  return type === 'eum' ? 'KTX-이음' : 'KTX';
}

function historyTitle(item) {
  return item.searchType === 'formation'
    ? `${planTypeName(item.planType)} ${item.value}편성`
    : `${item.value}번 열차`;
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
    retryButton.setAttribute('aria-label', `${historyTitle(item)} ${formatHistoryDate(item.date)} 다시 조회`);

    const title = document.createElement('span');
    title.className = 'history-train';
    title.textContent = historyTitle(item);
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
    removeButton.setAttribute('aria-label', `${historyTitle(item)} 검색기록 삭제`);
    removeButton.textContent = '×';
    row.append(retryButton, removeButton);
    historyList.appendChild(row);
  });
}

function addSearchHistory(searchType, value, date, planType = 'ktx') {
  searchHistory = searchHistory.filter((item) => !(item.searchType === searchType && item.value === value && item.date === date && item.planType === planType));
  searchHistory.unshift({ searchType, value, date, planType, searchedAt: Date.now() });
  searchHistory = searchHistory.slice(0, HISTORY_LIMIT);
  saveSearchHistory();
  renderSearchHistory();
}

function setSearchMode(mode) {
  searchMode = mode === 'formation' ? 'formation' : 'trainNo';
  const formationMode = searchMode === 'formation';
  modeTrainNoButton.classList.toggle('is-active', !formationMode);
  modeFormationButton.classList.toggle('is-active', formationMode);
  modeTrainNoButton.setAttribute('aria-pressed', String(!formationMode));
  modeFormationButton.setAttribute('aria-pressed', String(formationMode));
  planTypeField.hidden = !formationMode;
  searchValueLabel.textContent = formationMode ? '편성 번호' : '열차 번호';
  searchValueInput.placeholder = formationMode
    ? (planTypeInput.value === 'eum' ? '예: 518' : '예: 21')
    : '예: 37';
  searchValueInput.maxLength = formationMode ? 4 : 6;
  submitText.textContent = formationMode ? '편성 정보 조회' : '운행 정보 조회';
  formNote.textContent = formationMode
    ? (planTypeInput.value === 'eum'
      ? 'KTX-이음은 차량번호 501~599로 검색할 수 있습니다. 예: 차량번호 518은 엑셀 내부 편성번호 18과 연결됩니다.'
      : '차량 종류와 편성 번호를 선택하면 해당 차량의 운행 열차번호와 행로를 확인합니다.')
    : '열차번호를 입력하면 정차역별 도착·출발 시간과 지연 정보를 확인합니다.';
  results.hidden = true;
  formationSearchResults.hidden = true;
  resetFormationInlineTrainDetails();
  lastFormationSearchData = null;
  errorBox.hidden = true;
}

modeTrainNoButton.addEventListener('click', () => setSearchMode('trainNo'));
modeFormationButton.addEventListener('click', () => setSearchMode('formation'));
planTypeInput.addEventListener('change', () => {
  if (searchMode === 'formation') {
    searchValueInput.placeholder = planTypeInput.value === 'eum' ? '예: 518' : '예: 21';
    formNote.textContent = planTypeInput.value === 'eum'
      ? 'KTX-이음은 차량번호 501~599로 검색할 수 있습니다. 예: 차량번호 518은 엑셀 내부 편성번호 18과 연결됩니다.'
      : '차량 종류와 편성 번호를 선택하면 해당 차량의 운행 열차번호와 행로를 확인합니다.';
  }
});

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
  const item = searchHistory[index];
  setSearchMode(item.searchType);
  searchValueInput.value = item.value;
  planTypeInput.value = item.planType || 'ktx';
  dateInput.value = `${item.date.slice(0, 4)}-${item.date.slice(4, 6)}-${item.date.slice(6, 8)}`;
  form.requestSubmit();
});

clearHistoryButton.addEventListener('click', () => {
  if (searchHistory.length === 0 || !window.confirm('저장된 검색기록을 모두 삭제할까요?')) return;
  searchHistory = [];
  saveSearchHistory();
  renderSearchHistory();
});
renderSearchHistory();

async function checkUploadSetup() {
  try {
    const response = await fetch('/api/healthz', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    const info = await response.json();
    if (!response.ok) throw new Error(info.error || '설정 상태를 확인하지 못했습니다.');
    if (!info.storageConfigured) {
      uploadSetupStatus.textContent = 'Supabase 저장소 연결이 아직 설정되지 않았습니다. 연결을 완료해야 업로드한 편성표가 재배포 후에도 보관됩니다.';
      uploadSetupStatus.className = 'upload-setup-status is-warning';
    } else {
      uploadSetupStatus.textContent = '저장소 연결 완료 · 비밀번호 없이 KTX와 이음 편성표를 업로드할 수 있습니다.';
      uploadSetupStatus.className = 'upload-setup-status is-ready';
    }
  } catch (error) {
    uploadSetupStatus.textContent = error instanceof Error ? error.message : '업로드 설정 상태를 확인하지 못했습니다.';
    uploadSetupStatus.className = 'upload-setup-status is-warning';
  }
}

function setUploadStatus(type, message, state = '') {
  const target = document.getElementById(`${type}UploadStatus`);
  target.textContent = message;
  target.className = `upload-status${state ? ` ${state}` : ''}`;
}

function setUploadBusy(type, busy) {
  const button = document.getElementById(`${type}UploadButton`);
  button.disabled = busy;
  button.textContent = busy
    ? '업로드 중...'
    : (type === 'ktx' ? 'KTX 편성표 업로드' : '이음 편성표 업로드');
}

for (const type of ['ktx', 'eum']) {
  const formElement = document.getElementById(`${type}UploadForm`);
  const fileInput = document.getElementById(`${type}PlanFile`);
  const fileName = document.getElementById(`${type}FileName`);
  fileInput.addEventListener('change', () => {
    fileName.textContent = fileInput.files?.[0]?.name || '선택된 파일 없음';
  });
  formElement.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = fileInput.files?.[0];
    const planDate = uploadDateInput.value;
    if (!planDate) {
      setUploadStatus(type, '편성표 기준 날짜를 선택해 주세요.', 'is-error');
      uploadDateInput.focus();
      return;
    }
    if (!file) {
      setUploadStatus(type, '업로드할 엑셀 파일을 선택해 주세요.', 'is-error');
      fileInput.focus();
      return;
    }
    if (!/\.(xlsx|xlsm)$/i.test(file.name)) {
      setUploadStatus(type, 'Excel 파일(.xlsx, .xlsm)만 업로드할 수 있습니다.', 'is-error');
      return;
    }

    const body = new FormData();
    body.append('planType', type);
    body.append('planDate', planDate);
    body.append('file', file, file.name);
    setUploadBusy(type, true);
    setUploadStatus(type, '파일을 분석하고 저장하고 있습니다.');
    try {
      const response = await fetch('/api/formation-plans/upload', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '편성표 업로드에 실패했습니다.');
      setUploadStatus(type, payload.message || '편성표를 저장했습니다.', 'is-success');
      fileInput.value = '';
      fileName.textContent = '선택된 파일 없음';
    } catch (error) {
      setUploadStatus(type, error instanceof Error ? error.message : '업로드 중 오류가 발생했습니다.', 'is-error');
    } finally {
      setUploadBusy(type, false);
    }
  });
}

checkUploadSetup();

function setLoading(loading) {
  submitButton.disabled = loading;
  submitText.textContent = loading ? '조회 중...' : (searchMode === 'formation' ? '편성 정보 조회' : '운행 정보 조회');
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function formatDate(yyyymmdd) {
  return `${yyyymmdd.slice(0, 4)}년 ${Number(yyyymmdd.slice(4, 6))}월 ${Number(yyyymmdd.slice(6, 8))}일`;
}

function formatIsoDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  return match ? `${match[1]}.${match[2]}.${match[3]}` : '';
}

function createFormationCard(item, options = {}) {
  const card = document.createElement('article');
  card.className = 'formation-item';
  const top = document.createElement('div');
  top.className = 'formation-item-top';
  const diaBlock = document.createElement('div');
  diaBlock.className = 'formation-dia-block';
  const diaLabel = document.createElement('span');
  diaLabel.className = 'formation-field-label';
  diaLabel.textContent = options.formationSearch ? '편성표 종류 · DIA' : 'DIA';
  const diaValue = document.createElement('strong');
  diaValue.className = 'formation-dia';
  diaValue.textContent = options.formationSearch ? `${item.planTypeName || '편성표'} · ${item.dia || '-'}` : (item.dia || '-');
  diaBlock.append(diaLabel, diaValue);

  const setBlock = document.createElement('div');
  setBlock.className = 'formation-set-block';
  const setLabel = document.createElement('span');
  setLabel.className = 'formation-field-label';
  setLabel.textContent = '차량 편성';
  const setValue = document.createElement('strong');
  setValue.className = 'formation-set';
  let displayFormation = options.formationSearch
    ? (item.displayFormationNumber || item.formationNumber || item.formation)
    : (item.formationNumber || item.formation);
  if (!options.formationSearch && (options.planType === 'eum' || item.planType === 'eum') && /^\d{1,2}$/.test(String(displayFormation || ''))) {
    displayFormation = String(Number(displayFormation) + 500);
  }
  setValue.textContent = displayFormation ? `${displayFormation}편성` : '번호 미기재';
  setBlock.append(setLabel, setValue);
  if (options.formationSearch && item.internalFormationNumber && String(item.internalFormationNumber) !== String(displayFormation)) {
    const aliasNote = document.createElement('span');
    aliasNote.className = 'formation-alias-note';
    aliasNote.textContent = `엑셀 내부 번호 ${item.internalFormationNumber}`;
    setBlock.appendChild(aliasNote);
  }
  top.append(diaBlock, setBlock);

  const routeMeta = document.createElement('p');
  routeMeta.className = 'formation-route-meta';
  routeMeta.textContent = item.section || item.planTitle || '편성표 등록 정보';
  const route = document.createElement('p');
  route.className = 'formation-route';
  route.textContent = item.isInventory
    ? '운행 행로 없음 · 기지 대기/검수 현황'
    : (item.isIdle ? '운행 중인 열차 없음' : (item.route ? `운행 행로: ${item.route}` : '운행 행로 정보 없음'));
  card.append(top, routeMeta, route);

  if (item.currentLocation) {
    const location = document.createElement('p');
    location.className = 'formation-status formation-location';
    location.textContent = item.isInventory
      ? `현재 위치: ${item.currentLocation}`
      : (item.isIdle ? `운행 없음 · 현재 위치: ${item.currentLocation}` : `편성표 위치 정보: ${item.currentLocation}`);
    card.appendChild(location);
  }

  if (item.locationNote) {
    const note = document.createElement('p');
    note.className = 'formation-location-note';
    note.textContent = `비고: ${item.locationNote}`;
    card.appendChild(note);
  }

  if (item.arrivalTime && item.arrivalStation && item.finalDepot && item.finalDepotTime) {
    const endDepot = document.createElement('p');
    endDepot.className = 'formation-status formation-end-depot';
    const nextDay = item.finalDepotNextDay ? '다음 날 ' : '';
    endDepot.textContent = `${item.arrivalTime} ${item.arrivalStation} 도착 후 ${nextDay}${item.finalDepotTime}분 ${item.finalDepot} 입고`;
    card.appendChild(endDepot);
  } else if (item.finalDepot) {
    const endDepot = document.createElement('p');
    endDepot.className = 'formation-status formation-end-depot';
    if (item.isIdle || item.isInventory) {
      endDepot.textContent = `편성표 주박/대기 정보: ${item.finalDepot}`;
    } else {
      endDepot.textContent = item.finalDepotTime
        ? `${item.finalDepotTime}분 ${item.finalDepot} 입고 예정`
        : `편성표 입고/반복 정보: ${item.finalDepot}`;
    }
    card.appendChild(endDepot);
  }

  if (options.formationSearch) {
    const trains = Array.isArray(item.primaryTrainNos) ? item.primaryTrainNos : [];
    if (trains.length) {
      const trainBlock = document.createElement('div');
      trainBlock.className = 'formation-train-links';
      const label = document.createElement('span');
      label.className = 'formation-field-label';
      label.textContent = '운행 열차번호 (누르면 아래에 시간표 표시)';
      const chips = document.createElement('div');
      chips.className = 'train-number-chips';
      for (const trainNo of trains) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'train-number-chip';
        button.dataset.trainNo = trainNo;
        button.setAttribute('aria-pressed', 'false');
        button.textContent = `${trainNo}번`;
        chips.appendChild(button);
      }
      trainBlock.append(label, chips);
      card.appendChild(trainBlock);

    }
  }
  return card;
}

function renderInlineTrainDetails(panel, data, trainNo) {
  panel.replaceChildren();
  panel.hidden = false;

  const header = document.createElement('div');
  header.className = 'inline-train-header';
  const titleWrap = document.createElement('div');
  const eyebrow = document.createElement('p');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = 'TRAIN INFORMATION';
  const heading = document.createElement('h4');
  heading.className = 'inline-train-title';
  heading.textContent = `${trainNo}번 열차 운행정보`;
  titleWrap.append(eyebrow, heading);
  const typePill = document.createElement('span');
  typePill.className = 'type-pill';
  typePill.textContent = data.trainType || '열차';
  header.append(titleWrap, typePill);

  const meta = document.createElement('div');
  meta.className = 'inline-train-meta';
  const date = document.createElement('span');
  date.textContent = data.date ? formatDate(String(data.date)) : '';
  const separator = document.createElement('span');
  separator.className = 'meta-divider';
  const count = document.createElement('strong');
  count.textContent = `${Array.isArray(data.stops) ? data.stops.length : 0}개 정차역`;
  meta.append(date, separator, count);

  const tableWrap = document.createElement('div');
  tableWrap.className = 'table-scroll inline-train-table-scroll';
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  for (const label of ['정차역', '도착', '출발', '지연']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headerRow.appendChild(th);
  }
  thead.appendChild(headerRow);
  const tbody = document.createElement('tbody');
  for (const stop of (Array.isArray(data.stops) ? data.stops : [])) {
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
    delayCell.className = delay === null || delay === undefined || delay === 0 ? 'delay no-delay' : 'delay';
    delayCell.textContent = delay === null || delay === undefined || delay === 0 ? '-' : `${delay}분`;
    row.appendChild(delayCell);
    tbody.appendChild(row);
  }
  table.append(thead, tbody);
  tableWrap.appendChild(table);

  const footnote = document.createElement('p');
  footnote.className = 'inline-train-footnote';
  footnote.textContent = '편성 검색 결과는 그대로 유지됩니다. 다른 운행 열차번호를 누르면 아래 시간표 영역만 해당 열차 정보로 바뀝니다.';
  panel.append(header, meta, tableWrap, footnote);
}

function renderInlineTrainError(panel, message) {
  panel.replaceChildren();
  panel.hidden = false;
  const error = document.createElement('p');
  error.className = 'inline-train-error';
  error.setAttribute('role', 'alert');
  error.textContent = message;
  panel.appendChild(error);
}

function renderFormationInfo(info, trainNo) {
  const panel = document.getElementById('formationPanel');
  const dateLabel = document.getElementById('formationPlanDate');
  const message = document.getElementById('formationMessage');
  const matches = document.getElementById('formationMatches');
  matches.replaceChildren();
  panel.hidden = false;
  dateLabel.textContent = info?.date ? formatIsoDate(info.date) : '';
  if (!info || info.status === 'unregistered') {
    message.textContent = '이 날짜에 등록된 KTX 또는 KTX-이음 편성표가 없습니다.';
    return;
  }
  if (info.status === 'not-found') {
    message.textContent = `${trainNo}번 열차는 등록된 편성표에서 찾지 못했습니다.`;
    return;
  }
  const groups = Array.isArray(info.groups) ? info.groups : [];
  message.textContent = groups.length > 1
    ? '등록된 편성표에서 다음 차량 운용 정보를 찾았습니다.'
    : (info.status === 'linked' ? '괄호 안 연결 열차번호에서 확인된 참고용 편성 정보입니다.' : '등록된 편성표의 주 운행 행로에서 열차번호를 확인했습니다.');
  groups.forEach((group) => {
    const heading = document.createElement('p');
    heading.className = 'formation-group-heading';
    heading.textContent = `${group.planTypeName || planTypeName(group.planType)} 편성표`;
    matches.appendChild(heading);
    (group.matches || []).forEach((item) => matches.appendChild(createFormationCard(item, { planType: group.planType })));
  });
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
  formationSearchResults.hidden = true;
  results.hidden = false;
  results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFormationSearch(data) {
  resetFormationInlineTrainDetails();
  lastFormationSearchData = {
    date: String(data.date || ''),
    planType: data.planType || 'ktx',
    formation: String(data.formation || '')
  };
  const title = document.getElementById('formationSearchTitle');
  const type = document.getElementById('formationSearchType');
  const date = document.getElementById('formationSearchDate');
  const count = document.getElementById('formationSearchCount');
  const message = document.getElementById('formationSearchMessage');
  const matches = document.getElementById('formationSearchMatches');
  const rows = Array.isArray(data.matches) ? data.matches : [];
  matches.replaceChildren();
  title.textContent = `${data.formation}편성 운행·위치 정보`;
  type.textContent = planTypeName(data.planType);
  date.textContent = formatIsoDate(data.date);
  count.textContent = `${rows.length}건`;

  if (data.status === 'unregistered') {
    message.textContent = '선택한 날짜에 해당 차량 종류의 편성표가 등록되어 있지 않습니다. 아래 편성표 업로드 영역에서 먼저 등록해 주세요.';
  } else if (data.status === 'not-found') {
    message.textContent = `${data.formation}편성을 선택한 날짜의 ${planTypeName(data.planType)} 편성표에서 찾지 못했습니다.`;
  } else if (data.status === 'stabled') {
    message.textContent = '해당 날짜에 운행 열차는 없지만, 편성표의 비대·주박·기지 대기/검수 현황에서 현재 위치를 확인했습니다.';
    rows.forEach((item) => matches.appendChild(createFormationCard(item, { formationSearch: true })));
  } else {
    const operatingCount = Number.isFinite(Number(data.operatingCount)) ? Number(data.operatingCount) : rows.filter((item) => !item.isInventory && (item.primaryTrainNos || []).length).length;
    message.textContent = `${operatingCount}건의 운행 행로를 확인했습니다. 각 행로의 종착역과 입고 기지·시간을 표시합니다. 열차번호를 누르면 편성 검색 결과 아래 공통 영역에 시간표가 표시되며, 다른 번호를 누르면 그 영역만 바뀝니다.`;
    rows.forEach((item) => matches.appendChild(createFormationCard(item, { formationSearch: true })));
  }
  results.hidden = true;
  formationSearchResults.hidden = false;
  formationSearchResults.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function lookupTrainFromFormation(trainNo, button) {
  const panel = formationInlineTrainDetails;
  if (!panel) return;

  const sourceDate = String(lastFormationSearchData?.date || '');
  const date = sourceDate.replaceAll('-', '');
  if (!/^\d{8}$/.test(date)) {
    renderInlineTrainError(panel, '운행 날짜를 확인할 수 없습니다. 편성번호를 다시 조회해 주세요.');
    return;
  }

  // One shared result area sits below the full formation card. Selecting a
  // different train replaces this table without leaving the formation search.
  const requestToken = String((Number(panel.dataset.requestToken) || 0) + 1);
  panel.dataset.requestToken = requestToken;
  formationSearchResults.querySelectorAll('.train-number-chip').forEach((chip) => {
    const active = chip === button;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', String(active));
  });

  panel.hidden = false;
  panel.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'inline-train-loading';
  loading.textContent = `${trainNo}번 열차 운행정보를 조회하고 있습니다...`;
  loading.setAttribute('role', 'status');
  panel.appendChild(loading);

  try {
    const response = await fetch(`/api/search?trainNo=${encodeURIComponent(trainNo)}&date=${encodeURIComponent(date)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    const payload = await response.json();
    if (panel.dataset.requestToken !== requestToken) return;
    if (!response.ok) throw new Error(payload.error || '열차 정보를 조회하지 못했습니다.');
    if (!Array.isArray(payload.stops) || payload.stops.length === 0) {
      throw new Error('선택한 열차의 정차역 정보를 찾지 못했습니다. 해당 운행번호가 여객열차 조회 대상인지 확인해 주세요.');
    }

    renderInlineTrainDetails(panel, payload, trainNo);
    addSearchHistory('trainNo', String(trainNo), date, lastFormationSearchData?.planType || 'ktx');
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error) {
    if (panel.dataset.requestToken !== requestToken) return;
    renderInlineTrainError(panel, error instanceof Error ? error.message : '열차 조회 중 오류가 발생했습니다.');
  }
}
document.getElementById('formationSearchMatches').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-train-no]');
  if (!button || button.disabled) return;
  lookupTrainFromFormation(button.dataset.trainNo, button);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = searchValueInput.value.trim();
  const runDate = dateInput.value;
  const formationMode = searchMode === 'formation';
  const valid = formationMode ? /^\d{1,4}$/.test(value) : /^\d{1,6}$/.test(value);
  if (!valid) {
    showError(formationMode ? '편성 번호를 숫자로 입력해 주세요.' : '열차 번호를 숫자로 입력해 주세요.');
    searchValueInput.focus();
    return;
  }
  if (!runDate) {
    showError('운행 날짜를 선택해 주세요.');
    dateInput.focus();
    return;
  }
  errorBox.hidden = true;
  results.hidden = true;
  formationSearchResults.hidden = true;
  resetFormationInlineTrainDetails();
  lastFormationSearchData = null;
  setLoading(true);
  const date = runDate.replaceAll('-', '');
  try {
    if (formationMode) {
      const planType = planTypeInput.value;
      const response = await fetch(`/api/formation-search?formation=${encodeURIComponent(value)}&date=${encodeURIComponent(runDate)}&planType=${encodeURIComponent(planType)}`, { headers: { Accept: 'application/json' } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '편성 정보를 조회하지 못했습니다.');
      renderFormationSearch(payload);
      addSearchHistory('formation', value, date, planType);
    } else {
      const response = await fetch(`/api/search?trainNo=${encodeURIComponent(value)}&date=${encodeURIComponent(date)}`, { headers: { Accept: 'application/json' } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '열차 정보를 조회하지 못했습니다.');
      if (!Array.isArray(payload.stops) || payload.stops.length === 0) throw new Error('조회된 정차역 정보가 없습니다.');
      renderResults(payload);
      addSearchHistory('trainNo', value, date, 'ktx');
    }
  } catch (error) {
    showError(error instanceof Error ? error.message : '알 수 없는 오류가 발생했습니다.');
  } finally {
    setLoading(false);
  }
});

if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('/service-worker.js').catch(() => {}));
}
