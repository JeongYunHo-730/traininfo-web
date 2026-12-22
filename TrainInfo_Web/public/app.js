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

function renderResults(data) {
  document.getElementById('resultTrainNo').textContent = data.trainNo;
  document.getElementById('resultType').textContent = data.trainType;
  document.getElementById('resultDate').textContent = formatDate(data.date);
  document.getElementById('stopCount').textContent = `${data.stops.length}개 정차역`;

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
