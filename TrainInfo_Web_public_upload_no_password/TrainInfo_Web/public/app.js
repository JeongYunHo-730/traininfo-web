'use strict';

// Main portal: two distinct in-app destinations with browser history support.
const shellElement = document.querySelector('.shell');
const topbarElement = shellElement.querySelector('.topbar');
const homePageElement = document.getElementById('homePage');
const trainPageElement = document.getElementById('trainSearchPage');
const depotPageElement = document.getElementById('depotPage');
const pageBackButton = document.getElementById('pageBackButton');
const uploadPanelToggleButton = document.getElementById('uploadPanelToggle');
let activeAppPage = 'home';
let depotPageLoaded = false;

function setAppPage(page, pushHistory = true) {
  const nextPage = ['search', 'depot'].includes(page) ? page : 'home';
  if (pushHistory) history.pushState({ page: nextPage }, '', `#${nextPage}`);
  activeAppPage = nextPage;
  homePageElement.hidden = nextPage !== 'home';
  trainPageElement.hidden = nextPage !== 'search';
  depotPageElement.hidden = nextPage !== 'depot';
  pageBackButton.hidden = nextPage === 'home';
  uploadPanelToggleButton.hidden = nextPage !== 'search';
  document.body.dataset.appPage = nextPage;
  const bottomNav = document.getElementById('mobileBottomNav');
  if (bottomNav) bottomNav.hidden = nextPage === 'home';
  syncMobileBottomNav();
  if (nextPage === 'depot') {
    if (!depotPageLoaded) depotPageLoaded = true;
    loadDepotDashboard();
  }
  if (nextPage !== 'search') closeUploadPanel();
  window.scrollTo(0, 0);
  document.title = nextPage === 'depot'
    ? '기지 현황 | TrainInfo'
    : (nextPage === 'search' ? '열차·편성 조회 | TrainInfo' : 'TrainInfo | 열차 운행 정보');
}

function syncMobileBottomNav() {
  const nav = document.getElementById('mobileBottomNav');
  if (!nav) return;
  const uploadOpen = document.getElementById('planUpload')?.classList.contains('is-open') || false;
  const activeItems = [
    ['mobileTrainNav', activeAppPage === 'search' && searchMode === 'trainNo'],
    ['mobileFormationNav', activeAppPage === 'search' && searchMode === 'formation'],
    ['mobileDepotNav', activeAppPage === 'depot'],
    ['mobileUploadNav', activeAppPage === 'search' && uploadOpen]
  ];
  activeItems.forEach(([id, active]) => {
    const button = document.getElementById(id);
    if (!button) return;
    button.classList.toggle('is-active', Boolean(active));
    button.setAttribute('aria-current', active ? 'page' : 'false');
    button.setAttribute('aria-pressed', String(Boolean(active)));
  });
}

function pageFromLocation() {
  const value = String(location.hash || '').replace(/^#/, '').toLowerCase();
  return ['search', 'depot'].includes(value) ? value : 'home';
}

shellElement.querySelectorAll('[data-open-page]').forEach((button) => {
  button.addEventListener('click', () => setAppPage(button.dataset.openPage));
});
document.getElementById('brandHomeLink')?.addEventListener('click', (event) => {
  event.preventDefault();
  setAppPage('home');
});
pageBackButton?.addEventListener('click', () => setAppPage('home'));
window.addEventListener('popstate', () => setAppPage(pageFromLocation(), false));
const initialPage = pageFromLocation();
history.replaceState({ ...(history.state || {}), page: initialPage }, '', `#${initialPage}`);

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
const FAVORITES_KEY = 'traininfo-formation-favorites';
const FAVORITES_LIMIT = 40;
let favorites = loadFavorites();
let searchMode = 'trainNo';
let searchHistory = loadSearchHistory();
let lastFormationSearchData = null;
const DEPOT_FILTER_KEY = 'traininfo-depot-filter';
let activeDepotCategory = ['all', 'arrivals', 'base', 'station', 'unknown'].includes(localStorage.getItem(DEPOT_FILTER_KEY))
  ? localStorage.getItem(DEPOT_FILTER_KEY) : 'all';
let activeDepotPlace = 'all';
let cachedDepotPayload = null;
let depotRequestToken = 0;

const uploadDateInput = document.getElementById('planUploadDate');
const uploadSetupStatus = document.getElementById('uploadSetupStatus');
let uploadStorageReady = false;

function localDateValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

dateInput.value = localDateValue();
uploadDateInput.value = localDateValue();
document.getElementById('dashboardDate').value = localDateValue();
dateInput.addEventListener('change', () => {
  const dashboardDate = document.getElementById('dashboardDate');
  if (dashboardDate) { dashboardDate.value = dateInput.value; loadDepotDashboard(); }
});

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
  syncMobileBottomNav();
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

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter((item) => item && ['ktx', 'eum'].includes(item.planType) && /^\d{1,4}$/.test(String(item.value || ''))).slice(0, FAVORITES_LIMIT);
  } catch { return []; }
}

function saveFavorites() {
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); return true; }
  catch { return false; }
}

function favoriteKey(item) { return `${item.planType}:${String(item.value)}`; }
function isFavorite(planType, value) { return favorites.some((item) => favoriteKey(item) === favoriteKey({ planType, value })); }

function renderFavorites() {
  const list = document.getElementById('favoritesList');
  const empty = document.getElementById('favoritesEmpty');
  const count = document.getElementById('favoriteCount');
  if (!list || !empty || !count) return;
  list.replaceChildren();
  count.textContent = `${favorites.length}개`;
  empty.hidden = favorites.length > 0;
  favorites.forEach((item, index) => {
    const row = document.createElement('li');
    row.className = 'history-item';
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'history-retry';
    open.dataset.favoriteAction = 'open'; open.dataset.index = String(index);
    const text = document.createElement('span'); text.className = 'history-text';
    const title = document.createElement('span'); title.className = 'history-train';
    title.textContent = `${planTypeName(item.planType)} ${item.value}편성`;
    const sub = document.createElement('span'); sub.className = 'history-date';
    sub.textContent = '현재 조회 날짜로 검색';
    text.append(title, sub);
    const action = document.createElement('span'); action.className = 'history-retry-label'; action.textContent = '조회';
    open.append(text, action);
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'history-remove';
    remove.dataset.favoriteAction = 'remove'; remove.dataset.index = String(index); remove.setAttribute('aria-label', '즐겨찾기 삭제'); remove.textContent = '×';
    row.append(open, remove); list.append(row);
  });
}

function toggleFavorite(planType, value, button = null) {
  const item = { planType, value: String(value) };
  const key = favoriteKey(item);
  if (isFavorite(planType, value)) favorites = favorites.filter((saved) => favoriteKey(saved) !== key);
  else favorites.unshift(item);
  favorites = favorites.slice(0, FAVORITES_LIMIT);
  saveFavorites();
  renderFavorites();
  if (button) {
    const active = isFavorite(planType, value);
    button.classList.toggle('is-favorite', active);
    button.setAttribute('aria-pressed', String(active));
    button.textContent = active ? '★ 저장됨' : '☆ 즐겨찾기';
  }
}

const favoriteListElement = document.getElementById('favoritesList');
favoriteListElement?.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-favorite-action]');
  if (!button) return;
  const index = Number(button.dataset.index);
  if (!Number.isInteger(index) || index < 0 || index >= favorites.length) return;
  const item = favorites[index];
  if (button.dataset.favoriteAction === 'remove') {
    favorites.splice(index, 1); saveFavorites(); renderFavorites(); return;
  }
  setSearchMode('formation');
  planTypeInput.value = item.planType;
  searchValueInput.value = item.value;
  if (!dateInput.value) dateInput.value = localDateValue();
  form.requestSubmit();
});

function openUploadPanel() {
  const panel = document.getElementById('planUpload');
  const backdrop = document.getElementById('uploadPanelBackdrop');
  const toggle = document.getElementById('uploadPanelToggle');
  if (window.matchMedia('(min-width: 1280px)').matches) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  panel.hidden = false;
  panel.classList.add('is-open');
  backdrop.hidden = false;
  toggle?.setAttribute('aria-expanded', 'true');
  const mobileUpload = document.getElementById('mobileUploadNav');
  document.body.classList.add('upload-panel-open');
  syncMobileBottomNav();
  // Avoid focusing the date input automatically on iOS: doing so can open
  // the native date picker as soon as the upload sheet appears.
  window.setTimeout(() => panel.querySelector('.upload-close-button')?.focus({ preventScroll: true }), 80);
}

function closeUploadPanel() {
  const panel = document.getElementById('planUpload');
  const backdrop = document.getElementById('uploadPanelBackdrop');
  const toggle = document.getElementById('uploadPanelToggle');
  panel.classList.remove('is-open');
  backdrop.hidden = true;
  toggle?.setAttribute('aria-expanded', 'false');
  const mobileUpload = document.getElementById('mobileUploadNav');
  document.body.classList.remove('upload-panel-open');
  syncMobileBottomNav();
  if (!window.matchMedia('(min-width: 1280px)').matches) {
    panel.hidden = true;
    document.getElementById('uploadPanelToggle')?.focus({ preventScroll: true });
  }
}

function syncUploadPanelLayout() {
  const panel = document.getElementById('planUpload');
  if (window.matchMedia('(min-width: 1280px)').matches) {
    panel.hidden = false;
    panel.classList.remove('is-open');
    document.getElementById('uploadPanelBackdrop').hidden = true;
    document.body.classList.remove('upload-panel-open');
  } else if (!panel.classList.contains('is-open')) {
    panel.hidden = true;
  }
}

document.getElementById('uploadPanelToggle')?.addEventListener('click', openUploadPanel);
document.getElementById('mobileTrainNav')?.addEventListener('click', () => {
  if (activeAppPage !== 'search') setAppPage('search');
  if (searchMode !== 'trainNo') setSearchMode('trainNo');
  else { syncMobileBottomNav(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
});
document.getElementById('mobileFormationNav')?.addEventListener('click', () => {
  if (activeAppPage !== 'search') setAppPage('search');
  if (searchMode !== 'formation') setSearchMode('formation');
  else { syncMobileBottomNav(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
});
document.getElementById('mobileDepotNav')?.addEventListener('click', () => setAppPage('depot'));
document.getElementById('mobileUploadNav')?.addEventListener('click', () => {
  if (activeAppPage !== 'search') setAppPage('search');
  openUploadPanel();
});
document.getElementById('uploadPanelClose')?.addEventListener('click', closeUploadPanel);
document.getElementById('uploadPanelBackdrop')?.addEventListener('click', closeUploadPanel);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeUploadPanel(); });
window.addEventListener('resize', syncUploadPanelLayout);
syncUploadPanelLayout();
renderFavorites();

async function checkUploadSetup() {
  try {
    const response = await fetch('/api/healthz', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    const info = await response.json();
    if (!response.ok) throw new Error(info.error || '설정 상태를 확인하지 못했습니다.');
    uploadStorageReady = Boolean(info.storageReachable);
    if (!info.storageConfigured) {
      uploadSetupStatus.textContent = 'Supabase 환경변수가 설정되지 않았습니다. 현재는 편성표를 영구 저장할 수 없습니다.';
      uploadSetupStatus.className = 'upload-setup-status is-warning';
    } else if (!info.storageReachable) {
      uploadSetupStatus.textContent = `Supabase 환경변수는 있지만 데이터베이스 연결에 실패했습니다. Project URL, service_role 키, formation_plans 테이블을 확인해 주세요.${info.storageMessage ? ` (${info.storageMessage})` : ''}`;
      uploadSetupStatus.className = 'upload-setup-status is-warning';
    } else {
      uploadSetupStatus.textContent = 'Supabase 데이터베이스 연결 확인 완료 · 업로드한 편성표는 재배포 후에도 저장됩니다.';
      uploadSetupStatus.className = 'upload-setup-status is-ready';
    }
  } catch (error) {
    uploadStorageReady = false;
    uploadSetupStatus.textContent = error instanceof Error ? error.message : '업로드 설정 상태를 확인하지 못했습니다.';
    uploadSetupStatus.className = 'upload-setup-status is-warning';
  }
  for (const type of ['ktx', 'eum']) {
    const button = document.getElementById(`${type}UploadButton`);
    if (button) button.disabled = !canSaveUploadPreview(type);
  }
}

function setUploadStatus(type, message, state = '') {
  const target = document.getElementById(`${type}UploadStatus`);
  target.textContent = message;
  target.className = `upload-status${state ? ` ${state}` : ''}`;
}

function canSaveUploadPreview(type) {
  const state = uploadPreviewState[type];
  return Boolean(uploadStorageReady && state?.previewToken && state && !(state.preview?.blockingIssues || []).length);
}

function setUploadBusy(type, busy) {
  const previewButton = document.getElementById(`${type}PreviewButton`);
  const uploadButton = document.getElementById(`${type}UploadButton`);
  if (previewButton) previewButton.disabled = busy;
  if (uploadButton) uploadButton.disabled = busy || !canSaveUploadPreview(type);
  if (previewButton) previewButton.textContent = busy ? '분석 중...' : '미리보기';
  if (uploadButton) uploadButton.textContent = busy ? '처리 중...' : (type === 'ktx' ? 'KTX 편성표 저장' : '이음 편성표 저장');
}

const uploadPreviewState = { ktx: null, eum: null };

function renderUploadPreview(type, preview) {
  const target = document.getElementById(`${type}Preview`);
  target.replaceChildren();
  target.hidden = false;

  const blockingIssues = Array.isArray(preview.blockingIssues) ? preview.blockingIssues : [];
  const warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
  const comparison = preview.comparison || {};
  const title = document.createElement('strong');
  title.className = 'upload-preview-title';
  title.textContent = `${preview.sourceSheet || '선택 시트'} 시트 분석 · ${preview.selectedWeekday || ''}요일 기준`;
  target.append(title);

  const status = document.createElement('p');
  status.className = `upload-preview-state ${blockingIssues.length ? 'is-blocked' : (warnings.length ? 'is-warning' : 'is-ready')}`;
  status.textContent = blockingIssues.length
    ? `저장 차단 · 필수 확인 ${blockingIssues.length}건`
    : (warnings.length ? `확인 후 저장 가능 · 주의 ${warnings.length}건` : '기본 검증 통과 · 저장할 수 있습니다.');
  target.append(status);

  const grid = document.createElement('div');
  grid.className = 'upload-preview-stats';
  const stats = [
    ['읽은 행', preview.rowCount],
    ['고유 편성', preview.uniqueFormationCount],
    ['운행 행로', preview.operatingCount],
    ['대기/기지', preview.stabledCount]
  ];
  if (type === 'eum') stats.push(['기지 색상 범례', preview.depotColorLegendCount || 0]);
  stats.push(['역 주박', preview.stationStablingCount || 0]);
  stats.push(['기지 위치', preview.physicalDepotCount || 0]);
  stats.forEach(([label, value]) => {
    const tile = document.createElement('div'); tile.className = 'upload-preview-stat';
    const number = document.createElement('strong'); number.textContent = String(value ?? 0);
    const caption = document.createElement('span'); caption.textContent = label;
    tile.append(number, caption); grid.append(tile);
  });
  target.append(grid);

  const sourceInfo = document.createElement('p');
  sourceInfo.className = 'upload-preview-depots';
  const sheets = Array.isArray(preview.workbookSheets) ? preview.workbookSheets.join(' · ') : '';
  sourceInfo.textContent = `선택 시트: ${preview.sourceSheet || '-'} · 기준 날짜: ${preview.date || '-'}${preview.filenameDate ? ` · 파일명 날짜: ${preview.filenameDate}` : ''}${sheets ? ` · 시트: ${sheets}` : ''}`;
  target.append(sourceInfo);

  const depots = document.createElement('p'); depots.className = 'upload-preview-depots';
  depots.textContent = preview.depotSummary?.length
    ? `기지/위치 분류: ${preview.depotSummary.map((item) => `${item.depot} ${item.count}건`).join(' · ')}`
    : '기지/위치 분류: 확인된 항목 없음';
  target.append(depots);

  if (comparison.hasExisting) {
    const diff = document.createElement('div'); diff.className = 'upload-preview-diff';
    const diffTitle = document.createElement('strong'); diffTitle.textContent = `기존 저장본과 비교 · 기존 ${comparison.previousRowCount || 0}행`;
    const diffText = document.createElement('p');
    diffText.textContent = `신규 편성 ${comparison.addedCount || 0} · 삭제 편성 ${comparison.removedCount || 0} · 변경 편성 ${comparison.changedCount || 0} · 동일 편성 ${comparison.unchangedCount || 0}`;
    diff.append(diffTitle, diffText); target.append(diff);
  } else {
    const first = document.createElement('p'); first.className = 'upload-preview-depots'; first.textContent = '기존 저장본 없음 · 신규 편성표로 등록됩니다.'; target.append(first);
  }

  if (preview.requiresConfirmation) {
    const confirm = document.createElement('p');
    confirm.className = 'upload-preview-confirmation';
    confirm.textContent = '기존 저장본보다 인식된 편성 수가 크게 줄었습니다. 요일 시트와 엑셀 범위를 확인한 뒤 저장 여부를 결정해 주세요.';
    target.append(confirm);
  }
  if (blockingIssues.length) {
    const errorList = document.createElement('ul'); errorList.className = 'upload-preview-blockers';
    blockingIssues.forEach((issue) => { const li = document.createElement('li'); li.textContent = issue; errorList.append(li); });
    target.append(errorList);
  }
  if (warnings.length) {
    const warningList = document.createElement('ul'); warningList.className = 'upload-preview-warnings';
    warnings.forEach((warning) => { const li = document.createElement('li'); li.textContent = warning; warningList.append(li); });
    target.append(warningList);
  }
  if (!blockingIssues.length && !warnings.length) {
    const ok = document.createElement('p'); ok.className = 'upload-preview-ok'; ok.textContent = '저장 전 필수 검증을 통과했습니다.'; target.append(ok);
  }
  if (preview.samples?.length) {
    const details = document.createElement('details'); details.className = 'upload-preview-samples';
    const summary = document.createElement('summary'); summary.textContent = '인식된 편성 일부 보기';
    const list = document.createElement('ul');
    preview.samples.slice(0, 8).forEach((sample) => {
      const li = document.createElement('li');
      const formation = sample.displayFormation || sample.formation || '번호 없음';
      const place = sample.currentLocation || sample.finalDepot || '운행 정보';
      li.textContent = `${formation} · ${sample.dia || '-'} · ${place}${sample.finalDepotTime ? ` · ${sample.finalDepotTime} 입고` : ''}`;
      list.append(li);
    });
    details.append(summary, list); target.append(details);
  }
}

async function readUploadApiResponse(response, fallbackMessage) {
  const text = await response.text();
  if (!text.trim()) {
    throw new Error(`서버 응답이 비어 있습니다. (HTTP ${response.status}) Render 배포 로그를 확인해 주세요.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    const excerpt = text.replace(/\s+/g, ' ').slice(0, 180);
    throw new Error(`서버 응답을 JSON으로 읽지 못했습니다. (HTTP ${response.status}) ${excerpt || fallbackMessage}`);
  }
}

function makeUploadFormData(type, file, planDate, confirmLargeChange = false) {
  const body = new FormData();
  body.append('planType', type); body.append('planDate', planDate);
  if (confirmLargeChange) body.append('confirmLargeChange', 'true');
  body.append('file', file, file.name);
  return body;
}

uploadDateInput.addEventListener('change', () => {
  for (const type of ['ktx', 'eum']) {
    uploadPreviewState[type] = null;
    document.getElementById(`${type}UploadButton`).disabled = true;
    document.getElementById(`${type}Preview`).hidden = true;
    setUploadStatus(type, '기준 날짜가 변경되었습니다. 파일 미리보기를 다시 실행해 주세요.');
  }
  document.getElementById('planHistoryPanel').hidden = true;
});

for (const type of ['ktx', 'eum']) {
  const formElement = document.getElementById(`${type}UploadForm`);
  const fileInput = document.getElementById(`${type}PlanFile`);
  const fileName = document.getElementById(`${type}FileName`);
  const previewButton = document.getElementById(`${type}PreviewButton`);
  const uploadButton = document.getElementById(`${type}UploadButton`);
  const previewBox = document.getElementById(`${type}Preview`);
  fileInput.addEventListener('change', () => {
    fileName.textContent = fileInput.files?.[0]?.name || '선택된 파일 없음';
    uploadPreviewState[type] = null;
    previewBox.hidden = true;
    uploadButton.disabled = true;
    setUploadStatus(type, '파일을 선택한 후 미리보기를 실행해 주세요.');
  });
  previewButton.addEventListener('click', async () => {
    const file = fileInput.files?.[0];
    const planDate = uploadDateInput.value;
    if (!file) { setUploadStatus(type, '먼저 엑셀 파일을 선택해 주세요.', 'is-error'); fileInput.click(); return; }
    if (!planDate) { setUploadStatus(type, '편성표 기준 날짜를 선택해 주세요.', 'is-error'); uploadDateInput.focus(); return; }
    if (!/\.(xlsx|xlsm)$/i.test(file.name)) { setUploadStatus(type, 'Excel 파일(.xlsx, .xlsm)만 업로드할 수 있습니다.', 'is-error'); return; }
    setUploadBusy(type, true); setUploadStatus(type, '요일 시트, 편성번호, 행로와 기지 분류를 분석하고 있습니다.');
    try {
      const response = await fetch('/api/formation-plans/preview', { method: 'POST', headers: { Accept: 'application/json' }, body: makeUploadFormData(type, file, planDate) });
      const payload = await readUploadApiResponse(response, '미리보기를 만들지 못했습니다.');
      if (!response.ok) throw new Error(payload.error || '미리보기를 만들지 못했습니다.');
      if (!payload.previewToken && !(payload.preview?.blockingIssues || []).length) throw new Error('미리보기 임시 저장 토큰을 받지 못했습니다. 다시 미리보기를 실행해 주세요.');
      uploadPreviewState[type] = { fileName: file.name, size: file.size, lastModified: file.lastModified, date: planDate, preview: payload.preview, previewToken: payload.previewToken || '' };
      renderUploadPreview(type, payload.preview);
      uploadButton.disabled = !canSaveUploadPreview(type);
      setUploadStatus(type, canSaveUploadPreview(type)
        ? '미리보기 완료 · 검증 내용을 확인한 뒤 저장을 누르세요.'
        : '필수 검증에 실패했습니다. 오류를 수정한 엑셀로 다시 미리보기를 실행해 주세요.',
      canSaveUploadPreview(type) ? 'is-success' : 'is-error');
    } catch (error) {
      uploadPreviewState[type] = null; uploadButton.disabled = true;
      setUploadStatus(type, error instanceof Error ? error.message : '미리보기 중 오류가 발생했습니다.', 'is-error');
    } finally { setUploadBusy(type, false); uploadButton.disabled = !canSaveUploadPreview(type); }
  });
  formElement.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = fileInput.files?.[0]; const planDate = uploadDateInput.value; const preview = uploadPreviewState[type];
    if (!file || !preview || preview.fileName !== file.name || preview.size !== file.size || preview.lastModified !== file.lastModified || preview.date !== planDate) {
      setUploadStatus(type, '파일이나 날짜가 바뀌었습니다. 먼저 미리보기를 다시 실행해 주세요.', 'is-error'); uploadButton.disabled = true; return;
    }
    if (preview.preview.blockingIssues?.length) {
      setUploadStatus(type, '검증 실패가 있어 저장할 수 없습니다. 오류 항목을 확인해 주세요.', 'is-error');
      uploadButton.disabled = true;
      return;
    }
    if (!uploadStorageReady) {
      setUploadStatus(type, 'Supabase 연결이 확인되지 않아 저장할 수 없습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.', 'is-error');
      return;
    }
    if (preview.preview.warnings?.length && !window.confirm(`미리보기에서 주의 사항 ${preview.preview.warnings.length}개를 찾았습니다. 내용을 확인했으며 저장할까요?`)) return;
    if (preview.preview.requiresConfirmation && !window.confirm('기존 편성표보다 인식된 편성 수가 크게 줄었습니다. 요일 시트나 표 범위가 잘못 선택되었을 수 있습니다. 그래도 교체할까요?')) return;
    if (!window.confirm(`${planTypeName(type)} ${planDate} 편성표를 저장할까요? 같은 날짜의 기존 편성표는 새 파일로 교체됩니다.`)) return;
    setUploadBusy(type, true); setUploadStatus(type, '미리보기에서 분석한 결과를 저장하고 있습니다. 엑셀을 다시 분석하지 않습니다.');
    try {
      const response = await fetch('/api/formation-plans/upload', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          previewToken: preview.previewToken,
          planType: type,
          planDate,
          confirmLargeChange: Boolean(preview.preview.requiresConfirmation)
        })
      });
      const payload = await readUploadApiResponse(response, '편성표 저장에 실패했습니다.');
      if (!response.ok) throw new Error(payload.error || '편성표 저장에 실패했습니다.');
      setUploadStatus(type, `${payload.message || '편성표를 저장했습니다.'}${payload.historyWarning ? ` ${payload.historyWarning}` : ''}`, 'is-success');
      uploadPreviewState[type] = null; fileInput.value = ''; fileName.textContent = '선택된 파일 없음'; previewBox.hidden = true; uploadButton.disabled = true;
      loadDepotDashboard();
      const historyPanel = document.getElementById('planHistoryPanel'); if (!historyPanel.hidden) loadPlanHistory();
    } catch (error) {
      setUploadStatus(type, error instanceof Error ? error.message : '업로드 중 오류가 발생했습니다.', 'is-error');
    } finally { setUploadBusy(type, false); uploadButton.disabled = !canSaveUploadPreview(type); }
  });
}

async function loadPlanHistory() {
  const panel = document.getElementById('planHistoryPanel');
  const date = uploadDateInput.value;
  const types = ['ktx', 'eum'];
  panel.hidden = false; panel.replaceChildren();
  const loading = document.createElement('p'); loading.className = 'dashboard-status'; loading.textContent = '이력을 불러오고 있습니다.'; panel.append(loading);
  try {
    const all = [];
    for (const planType of types) {
      const response = await fetch(`/api/formation-plan-history?planType=${planType}&date=${encodeURIComponent(date)}`, { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '변경 이력을 불러오지 못했습니다.');
      (payload.versions || []).forEach((version) => all.push(version));
    }
    panel.replaceChildren();
    if (!all.length) { const empty = document.createElement('p'); empty.className = 'history-empty'; empty.textContent = '이전 버전이 없습니다. 새 편성표로 교체하면 기존 버전이 보관됩니다.'; panel.append(empty); return; }
    all.sort((a, b) => new Date(b.archived_at || 0) - new Date(a.archived_at || 0));
    all.forEach((version) => {
      const item = document.createElement('div'); item.className = 'plan-history-item';
      const meta = document.createElement('div'); meta.className = 'plan-history-meta';
      const title = document.createElement('strong'); title.textContent = `${planTypeName(version.plan_type)} · ${version.title || version.source_file || '이전 편성표'}`;
      const info = document.createElement('span'); info.textContent = `${version.row_count || 0}행 · ${new Date(version.archived_at).toLocaleString('ko-KR')}`;
      meta.append(title, info);
      const restore = document.createElement('button'); restore.type = 'button'; restore.className = 'small-outline-button'; restore.textContent = '이 버전 복구'; restore.dataset.restoreVersion = version.id;
      item.append(meta, restore); panel.append(item);
    });
  } catch (error) {
    panel.replaceChildren(); const message = document.createElement('p'); message.className = 'upload-status is-error'; message.textContent = error instanceof Error ? error.message : '이력 조회 오류'; panel.append(message);
  }
}

document.getElementById('loadPlanHistoryButton')?.addEventListener('click', loadPlanHistory);
document.getElementById('planHistoryPanel')?.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-restore-version]'); if (!button) return;
  if (!window.confirm('현재 편성표를 이력에 백업하고 선택한 이전 버전으로 복구할까요?')) return;
  button.disabled = true; button.textContent = '복구 중...';
  try {
    const response = await fetch('/api/formation-plan-restore', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ id: button.dataset.restoreVersion }) });
    const payload = await response.json(); if (!response.ok) throw new Error(payload.error || '복구에 실패했습니다.');
    button.textContent = '복구 완료';
    const notice = document.createElement('p'); notice.className = 'upload-status is-success'; notice.textContent = payload.message; document.getElementById('planHistoryPanel').prepend(notice);
    loadDepotDashboard();
  } catch (error) { button.disabled = false; button.textContent = '이 버전 복구'; window.alert(error instanceof Error ? error.message : '복구 오류'); }
});

document.getElementById('dashboardDate').value = localDateValue();
document.getElementById('dashboardDate').addEventListener('change', () => {
  const nextDate = document.getElementById('dashboardDate').value;
  if (nextDate && dateInput) dateInput.value = nextDate;
  loadDepotDashboard();
});
document.getElementById('refreshDepotDashboard').addEventListener('click', loadDepotDashboard);

function createDashboardSection(title, entries, formatter, date) {
  if (!entries || !entries.length) return null;
  const section = document.createElement('section'); section.className = 'depot-group-section';
  const heading = document.createElement('strong'); heading.textContent = `${title} ${entries.length}`;
  section.append(heading);
  entries.forEach((entry) => {
    const text = formatter(entry);
    const formationQuery = String(entry.formationQuery || '').trim();
    if (formationQuery && /^\d{1,4}$/.test(formationQuery)) {
      const line = document.createElement('button');
      line.type = 'button';
      line.className = 'depot-compact-link';
      line.dataset.depotFormation = 'true';
      line.dataset.planType = entry.planType || 'ktx';
      line.dataset.formationQuery = formationQuery;
      line.dataset.date = date;
      line.textContent = text;
      line.setAttribute('aria-label', `${dashboardFormationLabel(entry)} 상세 운행일정 조회`);
      section.append(line);
    } else {
      const line = document.createElement('p'); line.className = 'depot-compact-line';
      line.textContent = text;
      section.append(line);
    }
  });
  return section;
}

function isStationStablingName(value) {
  return /(?:주박|비대)/.test(String(value || '').replace(/[\s\r\n\t]/g, ''));
}

function categoryEntriesForGroup(group) {
  const legacyStabled = group.stabled || [];
  const station = Array.isArray(group.station)
    ? group.station
    : legacyStabled.filter((entry) => isStationStablingName(entry.location || group.depot));
  const base = Array.isArray(group.base)
    ? group.base
    : [
        ...legacyStabled.filter((entry) => !isStationStablingName(entry.location || group.depot)),
        ...(group.maintenance || [])
      ];
  return {
    arrivals: group.arrivals || [],
    base,
    station,
    unknown: group.unknown || []
  };
}

function entriesForCategory(group, category) {
  const entries = categoryEntriesForGroup(group);
  if (category === 'all') return entries;
  return { [category]: entries[category] || [] };
}

function renderDepotCategoryButtons(groups) {
  const counts = { all: 0, arrivals: 0, base: 0, station: 0, unknown: 0 };
  groups.forEach((group) => {
    const entries = categoryEntriesForGroup(group);
    Object.keys(entries).forEach((key) => { counts[key] += entries[key]?.length || 0; });
  });
  counts.all = counts.arrivals + counts.base + counts.station + counts.unknown;
  document.querySelectorAll('[data-depot-category]').forEach((button) => {
    const key = button.dataset.depotCategory;
    button.classList.toggle('is-active', key === activeDepotCategory);
    button.setAttribute('aria-pressed', String(key === activeDepotCategory));
    const count = button.querySelector(`[data-category-count="${key}"]`);
    if (count) count.textContent = String(counts[key] || 0);
  });
}

function groupsForActiveCategory(groups) {
  return groups.map((group) => ({
    ...group,
    visibleEntries: entriesForCategory(group, activeDepotCategory)
  })).filter((group) => Object.values(group.visibleEntries).some((items) => items?.length));
}

function renderDepotPlaceFilters(groups) {
  const holder = document.getElementById('depotPlaceFilter');
  holder.replaceChildren();
  const places = [...new Set(groups.map((group) => group.depot))].sort((a, b) => a.localeCompare(b, 'ko'));
  if (!places.length) { holder.hidden = true; activeDepotPlace = 'all'; return; }
  holder.hidden = false;
  const label = document.createElement('span'); label.className = 'depot-place-label';
  label.textContent = activeDepotCategory === 'station' ? '주박 장소' : (activeDepotCategory === 'base' ? '차량기지' : '장소');
  holder.append(label);
  const addButton = (value, text) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = `depot-place-chip${activeDepotPlace === value ? ' is-active' : ''}`;
    button.dataset.depotPlace = value; button.textContent = text; button.setAttribute('aria-pressed', String(activeDepotPlace === value)); holder.append(button);
  };
  addButton('all', '전체');
  places.forEach((place) => addButton(place, place));
}

function dashboardFormationLabel(entry) {
  const formation = String(entry.formation || '번호 미상').trim();
  const alreadyTyped = /(?:편성|KTX|산천|청룡|SRT)/i.test(formation);
  return alreadyTyped ? formation : `${formation}편성`;
}

function renderDepotDashboard() {
  const status = document.getElementById('depotDashboardStatus');
  const stats = document.getElementById('depotDashboardStats');
  const content = document.getElementById('depotDashboardContent');
  const groups = cachedDepotPayload?.depots || [];
  const date = document.getElementById('dashboardDate').value || localDateValue();
  stats.replaceChildren(); content.replaceChildren();
  if (!cachedDepotPayload) return;

  renderDepotCategoryButtons(groups);
  let visibleGroups = groupsForActiveCategory(groups);
  if (activeDepotPlace !== 'all' && !visibleGroups.some((group) => group.depot === activeDepotPlace)) activeDepotPlace = 'all';
  renderDepotPlaceFilters(visibleGroups);
  if (activeDepotPlace !== 'all') visibleGroups = visibleGroups.filter((group) => group.depot === activeDepotPlace);

  const counts = { arrivals: 0, base: 0, station: 0, unknown: 0 };
  visibleGroups.forEach((group) => Object.keys(counts).forEach((key) => { counts[key] += group.visibleEntries[key]?.length || 0; }));
  const statItems = [
    ['입고 예정', counts.arrivals],
    ['차량기지', counts.base],
    ['역 주박', counts.station],
    ['정보 미확인', counts.unknown]
  ];
  statItems.forEach(([label, value]) => {
    const chip = document.createElement('div'); chip.className = 'dashboard-stat';
    const number = document.createElement('strong'); number.textContent = String(value);
    const caption = document.createElement('span'); caption.textContent = label;
    chip.append(number, caption); stats.append(chip);
  });

  const categoryLabels = {
    all: '전체 차량', arrivals: '입고 예정 차량', base: '차량기지 차량',
    station: '역 주박 차량', unknown: '정보 미확인 차량'
  };
  const visibleCount = visibleGroups.reduce((sum, group) => sum + Object.values(group.visibleEntries).reduce((n, rows) => n + (rows?.length || 0), 0), 0);
  status.textContent = `${formatIsoDate(date)} 편성표 계획 기준 · ${categoryLabels[activeDepotCategory]} ${visibleCount}건${cachedDepotPayload.storageWarning ? ` · 주의: ${cachedDepotPayload.storageWarning}` : ''}`;
  status.classList.toggle('is-warning', Boolean(cachedDepotPayload.storageWarning));
  if (!visibleGroups.length) {
    const empty = document.createElement('p'); empty.className = 'history-empty';
    empty.textContent = activeDepotPlace === 'all' ? '선택한 카테고리에 해당하는 차량 정보가 없습니다.' : '선택한 장소에 표시할 차량 정보가 없습니다.';
    content.append(empty); return;
  }

  visibleGroups.forEach((group) => {
    const card = document.createElement('article'); card.className = 'depot-group-card';
    const heading = document.createElement('div'); heading.className = 'depot-group-heading';
    const title = document.createElement('h3'); title.textContent = group.depot;
    const groupCount = Object.values(group.visibleEntries).reduce((sum, items) => sum + (items?.length || 0), 0);
    const count = document.createElement('span'); count.className = 'depot-group-count'; count.textContent = `${groupCount}대`;
    heading.append(title, count);
    const sections = document.createElement('div'); sections.className = 'depot-group-sections';

    const byClock = (items, getTime, getNextDay = () => false) => [...(items || [])].sort((a, b) => {
      const aTime = String(getTime(a) || '').split(':').map(Number);
      const bTime = String(getTime(b) || '').split(':').map(Number);
      const aValue = aTime.length === 2 && aTime.every(Number.isFinite) ? (getNextDay(a) ? 1440 : 0) + aTime[0] * 60 + aTime[1] : 99999;
      const bValue = bTime.length === 2 && bTime.every(Number.isFinite) ? (getNextDay(b) ? 1440 : 0) + bTime[0] * 60 + bTime[1] : 99999;
      return aValue - bValue || String(a.formation).localeCompare(String(b.formation), 'ko');
    });
    const arrivals = createDashboardSection('입고 예정', byClock(group.visibleEntries.arrivals, (entry) => entry.depotTime, (entry) => entry.nextDay), (entry) => {
      const arrival = entry.arrivalTime ? `${entry.arrivalTime} ${entry.station || '도착역'} 도착` : '도착 시각 미기재';
      const depot = entry.depotTime ? `${entry.nextDay ? '다음 날 ' : ''}${entry.depotTime} 입고` : '입고 시각 미기재';
      return `${dashboardFormationLabel(entry)} · ${arrival} → ${depot}${entry.note ? ` (${entry.note})` : ''}`;
    }, date);
    const base = createDashboardSection('차량기지 편성', [...(group.visibleEntries.base || [])].sort((a, b) => String(a.formation).localeCompare(String(b.formation), 'ko')), (entry) => {
      return `${dashboardFormationLabel(entry)}${entry.note ? ` (${entry.note})` : ''}`;
    }, date);
    const station = createDashboardSection('역 주박 / 주박 예정', byClock(group.visibleEntries.station, (entry) => entry.arrivalTime), (entry) => {
      const arrival = entry.arrivalTime ? `${entry.arrivalTime} ${entry.station || '역'} 도착 · ` : '';
      const stablingTime = entry.stationStablingTime ? ` · 주박 표기 ${entry.stationStablingTime}` : '';
      return `${dashboardFormationLabel(entry)} · ${arrival}${entry.location || group.depot}${entry.planned ? ' 예정' : ''}${stablingTime}${entry.note ? ` (${entry.note})` : ''}`;
    }, date);
    const unknown = createDashboardSection('정보 미확인', group.visibleEntries.unknown || [], (entry) => {
      return `${dashboardFormationLabel(entry)}${entry.reason ? ` (${entry.reason})` : ''}`;
    }, date);
    [arrivals, base, station, unknown].filter(Boolean).forEach((section) => sections.append(section));
    card.append(heading, sections); content.append(card);
  });
}

async function loadDepotDashboard() {
  const dateField = document.getElementById('dashboardDate');
  const status = document.getElementById('depotDashboardStatus');
  const date = dateField.value || localDateValue();
  const requestToken = ++depotRequestToken;
  status.textContent = `${formatIsoDate(date)} 기지 현황을 불러오고 있습니다.`;
  status.classList.remove('is-warning');
  try {
    const response = await fetch(`/api/depot-status?date=${encodeURIComponent(date)}`, { cache: 'no-store' });
    const payload = await response.json();
    if (requestToken !== depotRequestToken) return;
    if (!response.ok) throw new Error(payload.error || '기지 현황을 불러오지 못했습니다.');
    cachedDepotPayload = payload;
    activeDepotPlace = 'all';
    renderDepotDashboard();
  } catch (error) {
    if (requestToken !== depotRequestToken) return;
    cachedDepotPayload = null;
    status.textContent = error instanceof Error ? error.message : '기지 현황 오류';
    status.classList.add('is-warning');
  }
}

document.getElementById('depotCategoryGrid')?.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-depot-category]');
  if (!button) return;
  activeDepotCategory = button.dataset.depotCategory;
  localStorage.setItem(DEPOT_FILTER_KEY, activeDepotCategory);
  activeDepotPlace = 'all';
  renderDepotDashboard();
});
document.getElementById('depotPlaceFilter')?.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-depot-place]');
  if (!button) return;
  activeDepotPlace = button.dataset.depotPlace;
  renderDepotDashboard();
});

document.getElementById('depotDashboardContent')?.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-depot-formation]');
  if (!button) return;
  const planType = button.dataset.planType === 'eum' ? 'eum' : 'ktx';
  const internalNumber = button.dataset.formationQuery;
  if (!/^\d{1,4}$/.test(internalNumber || '')) return;
  setAppPage('search');
  setSearchMode('formation');
  planTypeInput.value = planType;
  searchValueInput.value = planType === 'eum' && /^\d{1,2}$/.test(internalNumber)
    ? String(Number(internalNumber) + 500)
    : internalNumber;
  dateInput.value = button.dataset.date || document.getElementById('dashboardDate').value || localDateValue();
  form.requestSubmit();
});

checkUploadSetup();
if (initialPage !== 'home') setAppPage(initialPage, false);
else syncMobileBottomNav();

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
  if (options.formationSearch) {
    const favoriteButton = document.createElement('button');
    favoriteButton.type = 'button';
    favoriteButton.className = `favorite-toggle${isFavorite(item.planType || options.planType || 'ktx', displayFormation) ? ' is-favorite' : ''}`;
    favoriteButton.dataset.favoriteType = item.planType || options.planType || 'ktx';
    favoriteButton.dataset.favoriteValue = String(displayFormation || item.internalFormationNumber || '');
    favoriteButton.setAttribute('aria-pressed', String(isFavorite(favoriteButton.dataset.favoriteType, favoriteButton.dataset.favoriteValue)));
    favoriteButton.textContent = isFavorite(favoriteButton.dataset.favoriteType, favoriteButton.dataset.favoriteValue) ? '★ 저장됨' : '☆ 즐겨찾기';
    top.appendChild(favoriteButton);
  }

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

  if (item.finalStationLocation) {
    const planned = document.createElement('p');
    planned.className = 'formation-status formation-end-depot';
    planned.textContent = `최종 주박 예정: ${item.finalStationLocation}`;
    card.appendChild(planned);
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
    endDepot.textContent = item.finalDepotTime === item.arrivalTime
      ? `${item.arrivalTime} ${item.arrivalStation} 도착 · ${item.finalDepot} 입고${item.finalDepotNote ? ` · ${item.finalDepotNote}` : ''}`
      : `${item.arrivalTime} ${item.arrivalStation} 도착 후 ${nextDay}${item.finalDepotTime}분 ${item.finalDepot} 입고${item.finalDepotNote ? ` · ${item.finalDepotNote}` : ''}`;
    card.appendChild(endDepot);
  } else if (item.finalDepot) {
    const endDepot = document.createElement('p');
    endDepot.className = 'formation-status formation-end-depot';
    if (item.isIdle || item.isInventory) {
      endDepot.textContent = `편성표 위치: ${item.finalDepot}${item.finalDepotTime ? ` · ${item.finalDepotTime} 입고` : ''}${item.finalDepotNote ? ` · ${item.finalDepotNote}` : ''}`;
    } else {
      endDepot.textContent = item.finalDepotTime
        ? `${item.finalDepotTime}분 ${item.finalDepot} 입고 예정${item.finalDepotNote ? ` · ${item.finalDepotNote}` : ''}`
        : `편성표 입고 정보: ${item.finalDepot}${item.finalDepotNote ? ` · ${item.finalDepotNote}` : ''}`;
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
    if (info?.storageWarning) message.textContent += ` · 주의: ${info.storageWarning}`;
    return;
  }
  if (info.status === 'not-found') {
    message.textContent = `${trainNo}번 열차는 등록된 편성표에서 찾지 못했습니다.`;
    if (info.storageWarning) message.textContent += ` · 주의: ${info.storageWarning}`;
    return;
  }
  const groups = Array.isArray(info.groups) ? info.groups : [];
  message.textContent = groups.length > 1
    ? '등록된 편성표에서 다음 차량 운용 정보를 찾았습니다.'
    : (info.status === 'linked' ? '괄호 안 연결 열차번호에서 확인된 참고용 편성 정보입니다.' : '등록된 편성표의 주 운행 행로에서 열차번호를 확인했습니다.');
  if (info.storageWarning) message.textContent += ` · 주의: ${info.storageWarning}`;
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

function clockMinuteValue(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function durationLabel(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return '';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours && rest) return `대기 ${hours}시간 ${rest}분`;
  if (hours) return `대기 ${hours}시간`;
  return `대기 ${rest}분`;
}

function renderFormationTimeline(rows) {
  const panel = document.getElementById('formationTimeline');
  panel.replaceChildren();
  const entries = (rows || []).filter((row) => row.isInventory || (row.primaryTrainNos || []).length || (row.secondaryTrainNos || []).length || row.currentLocation || row.finalDepot);
  if (!entries.length) { panel.hidden = true; return; }

  entries.sort((a, b) => Number(a.sourceRow || 999999) - Number(b.sourceRow || 999999));
  let dayOffset = 0;
  let previousClock = null;
  entries.forEach((row) => {
    const rawClock = clockMinuteValue(row.departureTime || row.arrivalTime);
    if (rawClock !== null && previousClock !== null && rawClock < previousClock - 360) dayOffset += 1440;
    row.__timelineStart = rawClock === null ? null : rawClock + dayOffset;
    if (rawClock !== null) previousClock = rawClock;
  });
  entries.sort((a, b) => {
    if (a.__timelineStart === null && b.__timelineStart === null) return Number(a.sourceRow || 0) - Number(b.sourceRow || 0);
    if (a.__timelineStart === null) return 1;
    if (b.__timelineStart === null) return -1;
    return a.__timelineStart - b.__timelineStart;
  });

  const heading = document.createElement('div'); heading.className = 'timeline-heading';
  const title = document.createElement('strong'); title.textContent = '편성별 하루 운행 타임라인';
  const note = document.createElement('span'); note.textContent = '엑셀 편성표 계획 기준'; heading.append(title, note); panel.append(heading);
  const list = document.createElement('ol'); list.className = 'timeline-list';

  entries.forEach((row, index) => {
    const item = document.createElement('li'); item.className = `timeline-item${row.isInventory ? ' is-inventory' : ''}`;
    const time = document.createElement('div'); time.className = 'timeline-time';
    const eventClock = row.departureTime || row.arrivalTime || '';
    time.textContent = eventClock
      ? `${row.__timelineStart !== null && row.__timelineStart >= 1440 ? '다음 날 ' : ''}${eventClock}`
      : (row.currentLocation ? '대기' : '시간 미기재');
    const body = document.createElement('div'); body.className = 'timeline-body';
    const routeTitle = document.createElement('strong');
    const trainNumbers = [...new Set([...(row.primaryTrainNos || []), ...(row.secondaryTrainNos || [])].map(String))];
    routeTitle.textContent = trainNumbers.length ? `${trainNumbers.join(' · ')}번 열차 운행` : (row.currentLocation || row.finalDepot || '기지 대기/검수');
    body.append(routeTitle);

    if (trainNumbers.length) {
      const chips = document.createElement('div'); chips.className = 'timeline-train-chips';
      trainNumbers.forEach((trainNo) => {
        const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'timeline-train-chip';
        chip.dataset.trainNo = trainNo; chip.setAttribute('aria-label', `${trainNo}번 열차 시간표 보기`); chip.textContent = `${trainNo}번`;
        chips.append(chip);
      });
      body.append(chips);
    }

    const from = row.departureStation || row.origin || '';
    const to = row.arrivalStation || row.destination || '';
    const routeText = document.createElement('p');
    routeText.textContent = from || to ? `${from || '출발역 미기재'} → ${to || '도착역 미기재'}` : (row.route || row.locationNote || '운행 행로 정보');
    body.append(routeText);

    if (row.departureTime && from) {
      const departure = document.createElement('span'); departure.className = 'timeline-detail';
      departure.textContent = `${row.departureTime} ${from} 출발`; body.append(departure);
    }
    if (row.arrivalTime && to) {
      const arrival = document.createElement('span'); arrival.className = 'timeline-detail';
      arrival.textContent = `${row.arrivalTime} ${to} 도착`; body.append(arrival);
    }
    if (row.finalDepot) {
      const depot = document.createElement('span'); depot.className = 'timeline-depot';
      const depotClock = row.finalDepotTime ? `${row.finalDepotNextDay ? '다음 날 ' : ''}${row.finalDepotTime} ` : '';
      depot.textContent = row.finalDepotTime
        ? `${depotClock}${row.finalDepot} 입고${row.finalDepotNote ? ` · ${row.finalDepotNote}` : ''}`
        : `${row.finalDepot} 입고 시각 미기재${row.finalDepotNote ? ` · ${row.finalDepotNote}` : ''}`;
      body.append(depot);
    }
    if (row.finalStationLocation) {
      const planned = document.createElement('span'); planned.className = 'timeline-depot';
      planned.textContent = `최종 주박 예정: ${row.finalStationLocation}`; body.append(planned);
    }
    if (row.currentLocation) {
      const loc = document.createElement('span'); loc.className = 'timeline-location';
      const stablingClock = row.stationStablingTime ? ` · 표기 시각 ${row.stationStablingTime}` : '';
      loc.textContent = isStationStablingName(row.currentLocation)
        ? `역 주박: ${row.currentLocation}${stablingClock}${row.locationNote ? ` · ${row.locationNote}` : ''}`
        : `편성표 위치: ${row.currentLocation}${row.locationNote ? ` · ${row.locationNote}` : ''}`;
      body.append(loc);
    }

    const currentEnd = clockMinuteValue(row.arrivalTime);
    const next = entries[index + 1];
    const nextStart = next ? next.__timelineStart : null;
    if (!row.isInventory && currentEnd !== null && nextStart !== null && row.__timelineStart !== null) {
      const startDayOffset = Math.floor(row.__timelineStart / 1440) * 1440;
      let end = currentEnd + startDayOffset;
      // If arrival clock is earlier than departure clock, the trip ends the next day.
      while (end < row.__timelineStart) end += 1440;
      const gap = nextStart - end;
      if (gap >= 15 && gap <= 720) {
        const wait = document.createElement('span'); wait.className = 'timeline-wait';
        wait.textContent = durationLabel(gap); body.append(wait);
      }
    }
    item.append(time, body); list.append(item);
  });
  panel.append(list); panel.hidden = false;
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
  formationSearchResults.querySelectorAll('.storage-data-warning').forEach((node) => node.remove());
  matches.replaceChildren();
  const timelinePanel = document.getElementById('formationTimeline');
  timelinePanel.hidden = true;
  timelinePanel.replaceChildren();
  title.textContent = `${data.formation}편성 운행·위치 정보`;
  type.textContent = planTypeName(data.planType);
  date.textContent = formatIsoDate(data.date);
  count.textContent = `${rows.length}건`;

  if (data.status === 'unregistered') {
    message.textContent = '선택한 날짜에 편성표가 등록되어 있지 않습니다. 편성표 관리에서 파일을 등록할 수 있습니다.';
  } else if (data.status === 'not-found') {
    message.textContent = `${data.formation}편성을 선택한 날짜의 ${planTypeName(data.planType)} 편성표에서 찾지 못했습니다.`;
  } else {
    const operatingCount = Number.isFinite(Number(data.operatingCount)) ? Number(data.operatingCount) : rows.filter((item) => !item.isInventory && (item.primaryTrainNos || []).length).length;
    message.textContent = data.status === 'stabled'
      ? '운행 행로는 없지만 편성표의 기지·비대·주박·검수 현황에서 위치를 확인했습니다.'
      : `${operatingCount}건의 운행 행로를 확인했습니다. 열차번호를 누르면 아래 시간표만 바뀝니다.`;
    renderFormationTimeline(rows);
    rows.forEach((item) => matches.appendChild(createFormationCard(item, { formationSearch: true })));
  }
  if (data.storageWarning) {
    const warning = document.createElement('p');
    warning.className = 'storage-data-warning';
    warning.setAttribute('role', 'status');
    warning.textContent = data.storageWarning;
    message.after(warning);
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
formationSearchResults.addEventListener('click', (event) => {
  const favoriteButton = event.target.closest('button[data-favorite-value]');
  if (favoriteButton) {
    event.stopPropagation();
    toggleFavorite(favoriteButton.dataset.favoriteType, favoriteButton.dataset.favoriteValue, favoriteButton);
    return;
  }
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


// Apply the requested portal destination after all page modules are initialized.
setAppPage(initialPage, false);
