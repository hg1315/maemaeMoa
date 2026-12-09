// 날짜별(#/calendar): 일·월·년·누적 네 단계(F12·F27). 달력은 하나다(F19): 거래/사진·기록일/업로드일 전환이 없고 사진은 기록일 기준만 쓴다.
// - 누적(unit=all, F27): 격자 없이 전체 기간 종합과 연도별 누적 표. 오가는 전환은 확대·축소 없이 바로 바뀐다.
// - 일: 월 달력과 고른 날의 거래(위)·시장 일지(F39)·캡처(아래). 월: 한 해 12개월(3×4). 년: 10해(3×4, 마지막 두 칸은 비움). 기록이 있는 첫 해부터 10해씩이고 그 앞으로는 가지 않는다(앱 제보 33).
// - 일 칸: 그날 실현손익 줄임값과 거래 수. 거래 없이 사진만 있는 날은 작은 점(접근성 이름에 '사진 N장').
// - 칸의 초록은 사진(기록일) 또는 거래(거래일)가 한 건 이상 있는 기간이다.
// - 예전 주소의 view=photos·basis=upload는 무시하고 같은 날짜·단계로 연다(주소에서 지운다).
// - 아래 종합은 실제로 고른 날·달·해다(격자에 보이는 범위가 아니다). 값은 서버 응답 그대로다.
// - 단계를 바꾸면 판이 선택 칸으로 줄어들거나(일→월→년) 고른 칸에서 판으로 커진다(년→월→일).
// 데이터: 일 = /api/dashboard?from=&to=(by_date·totals)와 /api/calendar, 월·년 = /api/calendar/overview.

import { h, uid } from './dom.js';
import { getCalendar, getCalendarOverview, getDashboard, onDataChange } from './state.js';
import { captureGrid } from './grid.js';
import { NONE, formatCompact, formatCount, formatPnl, formatWon, groupDigits, isNum } from './format.js';
import { incomeNode } from './dividends.js';
import {
  WEEKDAYS,
  addDays,
  addMonths,
  daysInMonth,
  formatDateLong,
  formatMonth,
  isValidYmd,
  monthOf,
  monthRange,
  parseMonth,
  todayYmd,
  weekday,
  ymd,
} from './dates.js';
import { pnlNode, tradePager } from './trades.js';
import { recordButton, recordHint } from './components.js';
import { missingNotes, tradesHash } from './view-trades.js';
import { emptyPeriod, openMonthPicker, overviewMetrics, overviewMissing } from './calendar-overview.js';
import { dataTable } from './table.js';
import { api } from './api.js';
import { journalCard, openJournalDialog } from './journal.js';
import {
  MAX_YEAR,
  MIN_YEAR,
  createStage,
  decadeOf,
  inRangeDate,
  inRangeMonth,
  periodBoard,
  periodHasRecords,
  rememberDate,
  rememberedDate,
  yearOfMonth,
} from './calendar-zoom.js';

// 달력의 사진은 기록일 기준 하나다(F19).
const PHOTO_BASIS = 'record';

const LEVELS = ['day', 'month', 'year', 'all'];
const LEVEL_NAMES = ['일', '월', '년', '누적'];

function num(n) {
  return isNum(n) ? n : null;
}

function sumRow(label, value) {
  return h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', { class: 'num' }, value));
}

const pad2 = (n) => String(n).padStart(2, '0');

function yearParam(value, test) {
  if (typeof value !== 'string' || !/^[0-9]{4}$/.test(value)) return null;
  const year = Number(value);
  return year >= MIN_YEAR && year <= MAX_YEAR && test(year) ? year : null;
}

/** 종합 응답의 모양을 확인한다. 다르면 오류로 다룬다(빈 기간으로 칠하지 않는다). */
function overviewItems(data, unit, year = null) {
  if (!data || data.unit !== unit || !Array.isArray(data.items)) throw new Error('종합 기록 응답을 읽지 못했습니다.');
  if (unit === 'month' && Number(data.year) !== year) throw new Error('종합 기록 응답을 읽지 못했습니다.');
  return data.items.filter((row) => row && typeof row.period === 'string');
}

export async function renderDates(container, route, ctx) {
  const today = todayYmd();
  const params = route.params;
  // 예전 주소의 보기·기준 쿼리(view=photos, basis=upload). 값은 쓰지 않고 처음 그릴 때 주소에서만 지운다.
  const legacyQuery = params.has('view') || params.has('basis');
  // 고른 날(일 보기의 선택)과 고른 달(월·년 보기의 선택). 해는 고른 달의 해다.
  let selected = inRangeDate(params.get('date')) ? params.get('date') : today;
  // 날짜 링크 없이 처음 연 기본 '오늘'이면 참. 이 날은 그 달의 기억을 덮지도, 달에 들어갈 때 가리지도 않는다(계약 F12).
  let selectedIsDefault = !inRangeDate(params.get('date'));
  let selMonth = inRangeMonth(params.get('sel')) ? params.get('sel') : monthOf(selected);
  // 표시 범위: 일 판의 달, 월 판의 해, 년 판의 10년. 화살표는 이것만 바꾼다.
  let month = inRangeMonth(params.get('month')) ? params.get('month') : selMonth;
  let viewYear = yearParam(params.get('year'), () => true) ?? yearOfMonth(selMonth);
  // 년 판의 첫 해(주소 decade). 기록이 있는 가장 이른 해를 알면 그 해부터 10해씩, 모르면 10년 단위(앱 제보 33).
  // 주소의 decade는 첫 해를 처음 알았을 때 그 판에 맞춰 한 번 쓴다(urlDecade).
  let urlDecade = yearParam(params.get('decade'), () => true);
  let viewDecade = decadeOf(urlDecade ?? yearOfMonth(selMonth));
  let firstYear = null;
  let unit = LEVELS.includes(params.get('unit')) ? params.get('unit') : 'day';
  // 달에 들어갔는데 고를 날짜를 아직 정하지 못한 상태: null | 'pending' | 'failed'
  let restoreState = null;
  let restoreToken = 0;
  let dayShownFor = null; // 아래 상세가 보여 주는 날
  let monthToken = 0;
  let dayToken = 0;
  let photoToken = 0;
  let boardToken = 0;
  let sumToken = 0;
  const cells = new Map(); // 'YYYY-MM-DD' → {btn, line1, line2}

  const selYear = () => yearOfMonth(selMonth);
  // 판이 앞으로 갈 수 있는 가장 이른 해: 기록이 있는 첫 해(고른 해가 더 이르면 그 해). 모르면 제한 없음.
  const lowestYear = () => (firstYear === null ? MIN_YEAR : Math.min(firstYear, selYear()));
  /** 그 해가 들어 있는 년 판의 첫 해. */
  const yearPage = (year) =>
    firstYear === null ? decadeOf(year) : firstYear + Math.floor((year - firstYear) / 10) * 10;

  // ----- 뼈대 -----
  const monthTitle = h('button', { type: 'button', class: 'btn cal-title month-select-title', 'aria-live': 'polite', onclick: () =>
    openMonthPicker({ month, onSelect: (value) => enterMonth(value) }),
  });
  const prevMonthBtn = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '이전 달', onclick: () => shiftMonth(-1) }, '‹');
  const nextMonthBtn = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '다음 달', onclick: () => shiftMonth(1) }, '›');
  const grid = h('div', { class: 'cal-grid' });
  const calendarStatus = h('div', { class: 'zoom-status', role: 'status' });
  const restoreBox = h('div', { class: 'zoom-status', hidden: true });
  const legend = h('p', { class: 'hint cal-legend' });
  const calendar = h(
    'section',
    { class: 'card calendar', 'aria-label': '달력' },
    h(
      'div',
      { class: 'cal-head' },
      prevMonthBtn,
      monthTitle,
      nextMonthBtn,
      h('button', { type: 'button', class: 'btn', onclick: () => goTo(today) }, '오늘'),
    ),
    h(
      'div',
      { class: 'cal-weekdays', 'aria-hidden': 'true' },
      WEEKDAYS.map((name, index) => h('span', { class: index === 0 ? 'is-sun' : index === 6 ? 'is-sat' : null }, name)),
    ),
    grid,
    restoreBox,
    calendarStatus,
    legend,
  );
  const monthSum = h('section', { class: 'card month-sum', 'aria-label': '이 달 합계' });

  const dayTitle = h('h2', { class: 'day-title' });
  const tradesBox = h('section', { class: 'card day-block' });
  // 그날의 시장 일지(F39). 평가 기준 수익은 실현손익과 따로 보인다.
  const journalList = h('div', { class: 'mj-day' });
  const journalBox = h(
    'section',
    { class: 'card day-block' },
    h('div', { class: 'day-card-head' }, h('div', null, h('h3', { class: 'block-title' }, '이날의 시장 일지'))),
    journalList,
  );
  let journalToken = 0;
  const photosCount = h('p', { class: 'hint', role: 'status' });
  const photosList = h('div');
  const photosBox = h(
    'section',
    { class: 'card day-block' },
    h('div', { class: 'day-card-head' }, h('div', null, h('h3', { class: 'block-title' }, '이날의 캡처'), photosCount)),
    photosList,
  );
  const day = h(
    'section',
    { class: 'day' },
    h(
      'div',
      { class: 'day-head' },
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '이전 날', onclick: () => shiftDay(-1) }, '‹'),
      dayTitle,
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '다음 날', onclick: () => shiftDay(1) }, '›'),
    ),
    tradesBox,
    journalBox,
    photosBox,
  );

  // 월·년 격자판(표시 범위가 바뀌어도 같은 판을 다시 칠한다: 화살표의 초점이 그대로 남는다)
  const monthBoard = periodBoard({
    kind: 'month',
    prevLabel: '이전 해',
    nextLabel: '다음 해',
    onPrev: () => showMonthRange(viewYear - 1),
    onNext: () => showMonthRange(viewYear + 1),
    onPick: (value) => enterMonth(value, { zoom: 'in', cell: value }),
    onRetry: () => loadMonthBoard(),
  });
  const yearBoard = periodBoard({
    kind: 'year',
    prevLabel: '이전 10년',
    nextLabel: '다음 10년',
    onPrev: () => showYearRange(viewDecade - 10),
    onNext: () => showYearRange(viewDecade + 10),
    onPick: (value) => pickYear(Number(value)),
    onRetry: () => loadYearBoard(),
  });
  const stage = createStage();

  // 선택한 달·해의 종합(월·년 보기의 아래)
  const sumTitleId = uid('period-sum');
  const sumTitle = h('h2', { id: sumTitleId, class: 'section-title' });
  const sumBody = h('div', { class: 'period-sum-body' });
  const sumActions = h('div', { class: 'period-sum-actions' });
  const periodSum = h('section', { class: 'card period-sum', 'aria-labelledby': sumTitleId }, sumTitle, sumBody, sumActions);

  // 누적 보기(F27): 전체 기간 종합과 연도별 누적 표. 값은 서버 응답 그대로다(화면에서 통화를 더하지 않는다).
  const allTitleId = uid('all-sum');
  const allBody = h('div', { class: 'period-sum-body' });
  const allYearsTitleId = uid('all-years');
  const allYears = h('div', { class: 'all-years-body' });
  const allBoard = h(
    'div',
    { class: 'calendar-all' },
    h('section', { class: 'card period-sum', 'aria-labelledby': allTitleId },
      h('h2', { id: allTitleId, class: 'section-title', tabindex: '-1' }, '전체 기간 종합'), allBody),
    h('section', { class: 'card period-sum', 'aria-labelledby': allYearsTitleId },
      h('h2', { id: allYearsTitleId, class: 'section-title' }, '연도별 누적'), allYears),
  );
  let allToken = 0;

  const levelButtons = LEVELS.map((value, i) =>
    h('button', { type: 'button', class: 'seg-btn', onclick: () => setUnit(value) }, LEVEL_NAMES[i]));
  const levelSwitch = h('div', { class: 'segmented segmented-fill calendar-levels', role: 'group', 'aria-label': '일·월·년·누적 보기' }, levelButtons);
  const root = h(
    'section',
    { class: 'view' },
    h('div', { class: 'view-head' }, h('h1', { class: 'view-title' }, '달력')),
    levelSwitch,
    stage.el,
    monthSum,
    day,
    periodSum,
  );
  container.replaceChildren(root);

  // ----- 좌우 밀기: 왼쪽으로 일→월→년→누적, 오른쪽으로 누적→년→월→일 -----
  const SWIPE_MIN = 50;
  const SWIPE_RATIO = 1.5;
  const EDGE = 24;
  let swipe = null;
  let swipedAt = 0;
  stage.el.addEventListener('pointerdown', (event) => {
    swipedAt = 0; // 새 누름이 시작되면 이전 밀기의 칸 누름 막기를 푼다
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
    // 첫 손가락(isPrimary)이 아니면 두 손가락 이상이다. 그 동작은 버린다.
    // 첫 손가락이면 이전 동작의 손 뗌을 놓쳤어도 새로 시작한다.
    if (!event.isPrimary) {
      if (swipe) swipe.dead = true;
      return;
    }
    const nearEdge = event.clientX < EDGE || event.clientX > window.innerWidth - EDGE;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dead: nearEdge };
  });
  stage.el.addEventListener('pointerup', (event) => {
    const s = swipe;
    if (!s || s.id !== event.pointerId) return;
    swipe = null;
    if (s.dead) return;
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * SWIPE_RATIO) return;
    swipedAt = Date.now();
    if (stage.el.querySelector(':scope > [inert]')) return;
    const index = LEVELS.indexOf(unit) + (dx < 0 ? 1 : -1);
    if (index >= 0 && index < LEVELS.length) setUnit(LEVELS[index]);
  });
  stage.el.addEventListener('pointercancel', () => { swipe = null; });
  // 가로로 판정된 밀기는 브라우저의 스크롤·관성 동작이 시작되지 않게 막는다.
  // 그대로 두면 빠른 밀기 뒤 다음 탭이 관성을 멈추는 데 쓰여 click이 생기지 않는다.
  stage.el.addEventListener('touchmove', (event) => {
    const s = swipe;
    if (!s || s.dead || event.touches.length !== 1 || !event.cancelable) return;
    if (!s.horizontal) {
      const t = event.touches[0];
      const dx = Math.abs(t.clientX - s.x);
      const dy = Math.abs(t.clientY - s.y);
      if (dx < 10 || dx < dy * SWIPE_RATIO) return;
      s.horizontal = true;
    }
    event.preventDefault();
  }, { passive: false });
  stage.el.addEventListener('click', (event) => {
    if (!swipedAt || Date.now() - swipedAt > 600) return;
    swipedAt = 0;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  // ----- 주소 -----
  function syncRoute() {
    const query = new URLSearchParams();
    if (selected !== today) query.set('date', selected);
    if (selMonth !== monthOf(selected)) query.set('sel', selMonth);
    if (unit === 'day' && month !== selMonth) query.set('month', month);
    if (unit !== 'day') query.set('unit', unit);
    if (unit === 'month' && viewYear !== selYear()) query.set('year', String(viewYear));
    if (unit === 'year' && viewDecade !== yearPage(selYear())) query.set('decade', String(viewDecade));
    const qs = query.toString();
    ctx.replaceRoute(qs ? `#/calendar?${qs}` : '#/calendar');
  }

  // ----- 단계별 보이기 -----
  legend.textContent =
    '초록 칸은 거래 또는 사진(기록일 기준)이 있는 날입니다. 칸의 금액은 그날 매도에 적힌 실현손익을 줄여 쓴 값입니다(+ 이익, - 손실). 거래 없이 사진만 있는 날은 점으로 표시합니다. 날을 누르면 정확한 값이 나옵니다.';
  monthBoard.setLegend('초록 칸은 거래 또는 사진(기록일 기준)이 있는 달입니다. 테두리는 고른 달입니다.');
  yearBoard.setLegend('초록 칸은 거래 또는 사진(기록일 기준)이 있는 해입니다. 테두리는 고른 해입니다.');

  function renderMode() {
    for (const [i, btn] of levelButtons.entries()) btn.setAttribute('aria-pressed', String(LEVELS[i] === unit));
    monthSum.hidden = unit !== 'day';
    day.hidden = unit !== 'day';
    periodSum.hidden = unit === 'day' || unit === 'all';
  }

  // ----- 단계 바꾸기(확대·축소) -----
  function setUnit(value) {
    if (unit === value || !LEVELS.includes(value)) return;
    if (value === 'all') {
      goAll();
      return;
    }
    if (unit === 'all') {
      // 누적에서 나가는 전환은 확대·축소 없이 바로 바뀐다(F27).
      if (value === 'day') enterMonth(selMonth);
      else goLevel(value);
      return;
    }
    const zoom = LEVELS.indexOf(value) > LEVELS.indexOf(unit) ? 'out' : 'in';
    const yearCell = String(selYear());
    if (value === 'day') {
      // 월 판의 고른 달 칸, 또는 년 판의 고른 해 칸에서 일 달력이 커진다.
      enterMonth(selMonth, { zoom, cell: unit === 'month' ? selMonth : yearCell });
      return;
    }
    // 축소: 판이 새 판의 고른 칸으로 줄어든다. 확대(년→월): 고른 해 칸에서 12개월판이 커진다.
    goLevel(value, { zoom, cell: value === 'month' && zoom === 'out' ? selMonth : yearCell });
  }

  /** 월·년 판으로 간다. 표시 범위는 고른 달·해가 보이게 맞춘다. */
  function goLevel(value, { zoom = null, cell = null } = {}) {
    restoreToken += 1; // 아직 정하지 못한 날짜 찾기는 더 쓰지 않는다
    unit = value;
    if (value === 'month') {
      viewYear = selYear();
      paintMonthRange();
    } else {
      urlDecade = null; // 사용자가 판을 옮겼다
      viewDecade = yearPage(selYear());
      paintYearRange();
    }
    renderMode();
    stage.show(value === 'month' ? monthBoard.el : yearBoard.el, {
      zoom,
      cell,
      focus: () => (value === 'month' ? monthBoard.cell(selMonth) : yearBoard.cell(String(selYear()))),
    });
    syncRoute();
    loadPeriodSum();
  }

  /** 년 판(또는 누적 표)에서 해를 고른다: 그해의 월 판으로 간다. 다른 해면 같은 달(월)을 그해에서 고른다. */
  function pickYear(year, { zoom = 'in' } = {}) {
    if (!(year >= MIN_YEAR && year <= MAX_YEAR)) return;
    if (year !== selYear()) selMonth = `${String(year).padStart(4, '0')}-${selMonth.slice(5, 7)}`;
    goLevel('month', zoom ? { zoom, cell: String(year) } : {});
  }

  /** 누적 보기로 간다(F27). 고른 날·달은 그대로 둔다. */
  function goAll() {
    restoreToken += 1;
    boardToken += 1;
    sumToken += 1;
    unit = 'all';
    renderMode();
    stage.show(allBoard, { focus: () => allBoard.querySelector('.section-title') });
    syncRoute();
    loadAll();
  }

  async function loadAll() {
    if (unit !== 'all') return;
    const token = ++allToken;
    allBody.replaceChildren(h('p', { class: 'list-status', role: 'status' }, '전체 기간 종합을 불러오는 중…'));
    allYears.replaceChildren();
    try {
      const [data, dash] = await Promise.all([
        getCalendarOverview('year', ''),
        // 배당금 줄은 있을 때만 보인다. 대시보드를 읽지 못해도 누적 보기는 그대로 보인다.
        getDashboard({}).catch(() => null),
      ]);
      if (token !== allToken || unit !== 'all' || !root.isConnected) return;
      const items = overviewItems(data, 'year');
      const totals = data.totals && typeof data.totals === 'object' ? data.totals : emptyPeriod('');
      const empty = !(totals.record_assets > 0 || totals.trades > 0) && !items.some((row) => row.trades > 0 || row.record_assets > 0);
      if (empty) {
        allBody.replaceChildren(
          h('p', { class: 'hint' }, '아직 기록이 없습니다. ', recordHint()),
          h('div', { class: 'empty-actions' }, recordButton()),
        );
        allYears.replaceChildren(h('p', { class: 'hint' }, '기록이 있는 해가 없습니다.'));
        return;
      }
      const dividend = dash && dash.totals && isNum(dash.totals.dividend_amount) ? dash.totals.dividend_amount : null;
      allBody.replaceChildren(
        ...[
          overviewMetrics(totals),
          dividend !== null
            ? h('dl', { class: 'sum-rows overview-metrics' },
              sumRow('배당금', h('a', { class: 'sum-link num', href: '#/dividends' }, incomeNode(dividend), h('span', { 'aria-hidden': 'true' }, ' ›'))))
            : null,
          dividend !== null ? h('p', { class: 'hint' }, '배당금은 실현손익에 더하지 않고 따로 보입니다.') : null,
          overviewMissing(totals),
        ].filter(Boolean),
      );
      const rows = items.slice().sort((a, b) => a.period.localeCompare(b.period));
      const hasCumulative = rows.some((row) => Object.prototype.hasOwnProperty.call(row, 'cumulative_realized_pnl'));
      allYears.replaceChildren(
        ...[
          rows.length
            ? dataTable({
              caption: '연도별 누적 실현손익(연도 오름차순)',
              columns: [
                {
                  label: '연도',
                  cell: (row) => h('button', {
                    type: 'button',
                    class: 'btn btn-small all-year-link',
                    'aria-label': `${row.period}년 월별 보기`,
                    onclick: () => pickYear(Number(row.period), { zoom: null }),
                  }, `${row.period}년`),
                },
                { label: '거래', cls: 'num', cell: (row) => formatCount(num(row.trades), '건') },
                { label: '그해 실현손익', cls: 'num', cell: (row) => pnlNode(num(row.realized_pnl)) },
                { label: '누적 실현손익', cls: 'num', cell: (row) => pnlNode(num(row.cumulative_realized_pnl)) },
              ],
              rows,
            })
            : h('p', { class: 'hint' }, '기록이 있는 해가 없습니다.'),
          rows.length && !hasCumulative ? h('p', { class: 'hint' }, '이 서버는 누적 실현손익을 아직 주지 않아 —로 표시합니다.') : null,
          rows.length ? h('p', { class: 'hint' }, '누적 실현손익은 처음 해부터 그해까지 실현손익을 더한 값입니다. 연도를 누르면 그해의 월별 보기로 갑니다.') : null,
        ].filter(Boolean),
      );
    } catch (err) {
      if (token !== allToken || unit !== 'all' || !root.isConnected) return;
      allBody.replaceChildren(
        h('p', { class: 'list-status is-error', role: 'alert' }, `전체 기간 종합을 불러오지 못했습니다. ${(err && err.message) || ''}`.trim()),
        h('button', { type: 'button', class: 'btn', onclick: () => loadAll() }, '다시 조회'),
      );
    }
  }

  /**
   * 그 달의 일 판으로 간다(월 칸·'일' 단추·달 선택 시트).
   * 고를 날: 지금 고른 날이 그 달의 확정된 선택이면 그대로, 아니면 그 달에서 마지막으로 보던 날 → 최근 기록일
   * → 이번 달은 오늘·다른 달은 1일. 처음 연 기본 '오늘'은 그 달의 기억을 가리지 않는다.
   */
  function enterMonth(value, { zoom = null, cell = null } = {}) {
    if (!inRangeMonth(value) || !root.isConnected) return;
    restoreToken += 1;
    selMonth = value;
    month = value;
    const known = monthOf(selected) === value && !selectedIsDefault ? selected : rememberedDate(value);
    if (known) {
      selected = known;
      selectedIsDefault = false; // 기억에서 되살린 날도 확정된 선택이다
    }
    restoreState = known ? null : 'pending';
    unit = 'day';
    renderMode();
    renderCalendar();
    paintRestore();
    stage.show(calendar, { zoom, cell, focus: () => selectedCell() || monthTitle });
    syncRoute();
    if (restoreState) {
      // 날짜를 정할 때까지 고른 날은 그대로다. 아래 상세가 비어 있지 않게 그 날을 보여 준다.
      if (dayShownFor !== selected) renderDay();
      resolveMonthDate(value);
    } else {
      renderDay();
    }
  }

  /** 그 달의 사진(기록일) 날짜와 거래일을 합친 가장 늦은 기록일. 조회 실패는 오류로 던진다. */
  async function latestRecordDate(value) {
    const range = monthRange(value);
    const [days, dash] = await Promise.all([
      getCalendar(value, PHOTO_BASIS),
      getDashboard({ from: range.from, to: range.to, scope: 'all' }),
    ]);
    if (!dash || !Array.isArray(dash.by_date)) throw new Error('거래 기록 응답을 읽지 못했습니다.');
    let latest = null;
    const consider = (date) => {
      if (isValidYmd(date) && monthOf(date) === value && (!latest || date > latest)) latest = date;
    };
    for (const entry of days) if (entry && entry.count > 0) consider(entry.date);
    for (const entry of dash.by_date) if (entry && num(entry.trades) > 0) consider(entry.date);
    return latest;
  }

  async function resolveMonthDate(value) {
    const token = ++restoreToken;
    restoreState = 'pending';
    paintRestore();
    try {
      const latest = await latestRecordDate(value);
      if (token !== restoreToken || unit !== 'day' || selMonth !== value || !root.isConnected) return;
      restoreState = null;
      paintRestore();
      selected = latest || (value === monthOf(today) ? today : `${value}-01`);
      // 자동으로 정한 최근 기록일·대체일도 확정된 선택이다. 아래 renderDay가 그 달의 보던 날로 남긴다.
      selectedIsDefault = false;
      markSelected();
      syncRoute();
      renderDay();
      const cell = selectedCell();
      const active = document.activeElement;
      if (cell && (!active || active === document.body || active === monthTitle)) cell.focus({ preventScroll: true });
    } catch (err) {
      if (token !== restoreToken || unit !== 'day' || selMonth !== value || !root.isConnected) return;
      // 조회 실패를 빈 달로 단정해 날짜를 바꾸지 않는다.
      restoreState = 'failed';
      paintRestore(err && err.message);
    }
  }

  function paintRestore(message = '') {
    if (!restoreState) {
      restoreBox.hidden = true;
      restoreBox.replaceChildren();
      return;
    }
    restoreBox.hidden = false;
    if (restoreState === 'pending') {
      restoreBox.setAttribute('role', 'status');
      restoreBox.replaceChildren(h('p', { class: 'list-status' }, `${formatMonth(selMonth)}에서 고를 날짜를 확인하는 중…`));
      return;
    }
    restoreBox.setAttribute('role', 'alert');
    restoreBox.replaceChildren(
      h('p', { class: 'list-status is-error' }, `${formatMonth(selMonth)}의 기록을 확인하지 못해 날짜를 고르지 않았습니다. ${message || ''}`.trim()),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => resolveMonthDate(selMonth) }, '다시 시도'),
    );
  }

  // ----- 월 판 -----
  function paintMonthRange() {
    const items = Array.from({ length: 12 }, (_, i) => {
      const value = `${String(viewYear).padStart(4, '0')}-${pad2(i + 1)}`;
      return { value, name: `${i + 1}월`, label: `${viewYear}년 ${i + 1}월`, now: value === monthOf(today) ? '이번 달' : null };
    });
    monthBoard.setRange({
      text: `${viewYear}년`,
      groupLabel: `${viewYear}년 12개월`,
      items,
      prevDisabled: viewYear <= lowestYear(),
      nextDisabled: viewYear >= MAX_YEAR,
    });
    monthBoard.setSelected(selMonth);
    loadMonthBoard();
  }

  function showMonthRange(year) {
    if (!(year >= lowestYear() && year <= MAX_YEAR) || unit !== 'month') return;
    viewYear = year;
    paintMonthRange();
    paintSumActions();
    syncRoute();
  }

  async function loadMonthBoard() {
    const token = ++boardToken;
    const year = viewYear;
    monthBoard.loading();
    try {
      const data = await getCalendarOverview('month', String(year));
      if (token !== boardToken || unit !== 'month' || viewYear !== year || !root.isConnected) return;
      monthBoard.ready(new Map(overviewItems(data, 'month', year).map((row) => [row.period, row])));
    } catch (err) {
      if (token !== boardToken || unit !== 'month' || viewYear !== year || !root.isConnected) return;
      monthBoard.failed(err && err.message);
    }
  }

  // ----- 년 판 -----
  function paintYearRange() {
    // 판은 첫 해에 맞춰 10해씩이라 1900 앞·9999 뒤로 걸치면 그 안의 해만 보인다.
    const from = Math.max(viewDecade, MIN_YEAR);
    const last = Math.min(viewDecade + 9, MAX_YEAR);
    const count = last - from + 1;
    const items = Array.from({ length: count }, (_, i) => {
      const year = from + i;
      return { value: String(year), name: `${year}년`, label: `${year}년`, now: String(year) === today.slice(0, 4) ? '올해' : null };
    });
    yearBoard.setRange({
      text: `${from}~${last}년`,
      groupLabel: `${from}~${last}년`,
      items,
      blanks: 12 - count,
      prevDisabled: viewDecade <= lowestYear(),
      nextDisabled: viewDecade + 10 > MAX_YEAR,
    });
    yearBoard.setSelected(String(selYear()));
    loadYearBoard();
  }

  function showYearRange(start) {
    if (!(start + 9 >= lowestYear() && start <= MAX_YEAR) || unit !== 'year') return;
    urlDecade = null;
    viewDecade = yearPage(start);
    paintYearRange();
    paintSumActions();
    syncRoute();
  }

  /** 기록(사진 기록일·거래)이 있는 가장 이른 해. 없으면 null. */
  function firstRecordYear(items) {
    let first = null;
    for (const row of items) {
      if (!/^[0-9]{4}$/.test(row.period) || !periodHasRecords(row)) continue;
      const year = Number(row.period);
      if (year >= MIN_YEAR && year <= MAX_YEAR && (first === null || year < first)) first = year;
    }
    return first;
  }

  /**
   * 가장 이른 해가 바뀌면 지금 판의 범위와 ‹ 단추를 다시 맞춘다. 처음 알았을 때 주소에 decade가 있으면
   * 그 해가 든 판(가장 이른 해보다 앞이면 가장 이른 해의 판)을 지키고, 아니면 고른 해가 있는 판으로 간다.
   */
  function applyFirstYear(items) {
    const first = firstRecordYear(items);
    const asked = urlDecade;
    urlDecade = null;
    if (first === firstYear) return;
    firstYear = first;
    if (!root.isConnected) return;
    if (unit === 'year') {
      if (asked === null) viewDecade = yearPage(selYear());
      else {
        const page = yearPage(asked);
        viewDecade = page + 9 < lowestYear() ? yearPage(lowestYear()) : page;
      }
      paintYearRange();
      paintSumActions();
      syncRoute();
    } else if (unit === 'month') {
      if (viewYear < lowestYear()) viewYear = selYear();
      paintMonthRange();
      syncRoute();
    }
  }

  function loadFirstYear() {
    getCalendarOverview('year', '')
      .then((data) => applyFirstYear(overviewItems(data, 'year')))
      .catch(() => {}); // 모르면 예전처럼 10년 단위로 둔다
  }

  async function loadYearBoard() {
    const token = ++boardToken;
    const start = viewDecade;
    yearBoard.loading();
    try {
      const data = await getCalendarOverview('year', '');
      if (token !== boardToken || unit !== 'year' || viewDecade !== start || !root.isConnected) return;
      const items = overviewItems(data, 'year');
      applyFirstYear(items);
      if (token !== boardToken) return; // 첫 해가 바뀌어 판을 다시 그렸다
      yearBoard.ready(new Map(items.map((row) => [row.period, row])));
    } catch (err) {
      if (token !== boardToken || unit !== 'year' || viewDecade !== start || !root.isConnected) return;
      yearBoard.failed(err && err.message);
    }
  }

  // ----- 선택한 달·해 종합 -----
  async function loadPeriodSum() {
    if (unit === 'day' || unit === 'all') return;
    const token = ++sumToken;
    const kind = unit;
    const year = selYear();
    const period = kind === 'month' ? selMonth : String(year);
    sumTitle.textContent = kind === 'month' ? `${formatMonth(selMonth)} 종합` : `${year}년 종합`;
    paintSumActions();
    sumBody.replaceChildren(h('p', { class: 'list-status', role: 'status' }, '종합 기록을 불러오는 중…'));
    try {
      const data = kind === 'month' ? await getCalendarOverview('month', String(year)) : await getCalendarOverview('year', '');
      if (token !== sumToken || unit !== kind || !root.isConnected) return;
      const items = overviewItems(data, kind, kind === 'month' ? year : null);
      const row = items.find((item) => item.period === period) || emptyPeriod(period);
      const empty = !(row.record_assets > 0 || row.trades > 0);
      sumBody.replaceChildren(
        ...[
          empty ? h('p', { class: 'hint' }, kind === 'month' ? '이 달에는 사진과 거래 기록이 없습니다.' : '이 해에는 사진과 거래 기록이 없습니다.') : null,
          overviewMetrics(row),
          overviewMissing(row),
        ].filter(Boolean),
      );
    } catch (err) {
      if (token !== sumToken || unit !== kind || !root.isConnected) return;
      sumBody.replaceChildren(
        h('p', { class: 'list-status is-error', role: 'alert' }, `종합 기록을 불러오지 못했습니다. ${(err && err.message) || ''}`.trim()),
        h('button', { type: 'button', class: 'btn', onclick: () => loadPeriodSum() }, '다시 조회'),
      );
    }
  }

  function paintSumActions() {
    if (unit === 'day' || unit === 'all') {
      sumActions.replaceChildren();
      return;
    }
    const year = selYear();
    const yyyy = String(year).padStart(4, '0');
    if (unit === 'month') {
      sumActions.replaceChildren(
        ...[
          viewYear !== year
            ? h('button', { type: 'button', class: 'btn btn-block', onclick: () => showMonthRange(year) }, `고른 달이 있는 ${year}년 보기`)
            : null,
          h(
            'button',
            { type: 'button', class: 'btn btn-primary btn-block', onclick: () => enterMonth(selMonth, { zoom: 'in', cell: selMonth }) },
            `${formatMonth(selMonth)} 일별 보기`,
          ),
          h('a', { class: 'btn btn-block', href: tradesHash(monthRange(selMonth)) }, '이 달 거래 내역 보기'),
        ].filter(Boolean),
      );
      return;
    }
    const start = yearPage(year);
    const begin = Math.max(start, MIN_YEAR);
    const end = Math.min(start + 9, MAX_YEAR);
    sumActions.replaceChildren(
      ...[
        viewDecade !== start
          ? h('button', { type: 'button', class: 'btn btn-block', onclick: () => showYearRange(start) }, `고른 해가 있는 ${begin}~${end}년 보기`)
          : null,
        h(
          'button',
          { type: 'button', class: 'btn btn-primary btn-block', onclick: () => goLevel('month', { zoom: 'in', cell: String(year) }) },
          `${year}년 월별 보기`,
        ),
        h('a', { class: 'btn btn-block', href: tradesHash({ from: `${yyyy}-01-01`, to: `${yyyy}-12-31` }) }, '이 해 거래 내역 보기'),
      ].filter(Boolean),
    );
  }

  // ----- 일 판 -----
  function selectedCell() {
    const cell = cells.get(selected);
    return cell ? cell.btn : null;
  }

  function markSelected() {
    for (const [date, cell] of cells) {
      const on = date === selected;
      cell.btn.classList.toggle('is-selected', on);
      cell.btn.setAttribute('aria-pressed', String(on));
    }
  }

  function renderCalendar() {
    const { y, m } = parseMonth(month);
    monthTitle.textContent = formatMonth(month);
    monthTitle.setAttribute('aria-label', `${formatMonth(month)} · 연도와 달 선택`);
    prevMonthBtn.disabled = !inRangeMonth(addMonths(month, -1)) || addMonths(month, -1) === month;
    nextMonthBtn.disabled = !inRangeMonth(addMonths(month, 1)) || addMonths(month, 1) === month;
    cells.clear();
    const nodes = [];
    const lead = weekday(y, m, 1);
    for (let i = 0; i < lead; i += 1) nodes.push(h('span', { class: 'cal-blank', 'aria-hidden': 'true' }));
    const total = daysInMonth(y, m);
    for (let d = 1; d <= total; d += 1) {
      const date = ymd(y, m, d);
      const line1 = h('span', { class: 'cal-line cal-pnl', 'aria-hidden': 'true' });
      const line2 = h('span', { class: 'cal-line cal-count', 'aria-hidden': 'true' });
      const btn = h(
        'button',
        {
          type: 'button',
          class: date === today ? 'cal-day is-today' : 'cal-day',
          'aria-pressed': 'false',
          'aria-label': dayLabel(date, ['기록 확인 중']),
          onclick: () => select(date),
        },
        h('span', { class: 'cal-num' }, d),
        line1,
        line2,
      );
      cells.set(date, { btn, line1, line2 });
      nodes.push(btn);
    }
    grid.replaceChildren(...nodes);
    markSelected();
    loadMonth();
  }

  function dayLabel(date, extra) {
    const parts = [formatDateLong(date)];
    if (date === today) parts.push('오늘');
    return [...parts, ...extra].join(', ');
  }

  async function loadMonth() {
    monthToken += 1;
    const token = monthToken;
    const value = month;
    const range = monthRange(value);
    calendarStatus.replaceChildren();
    calendarStatus.setAttribute('role', 'status');
    grid.setAttribute('aria-busy', 'true');
    calendar.classList.add('is-loading');
    monthSum.replaceChildren(h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));
    const [photosRes, dashRes] = await Promise.allSettled([
      getCalendar(value, PHOTO_BASIS),
      getDashboard({ from: range.from, to: range.to, scope: 'all' }),
    ]);
    if (token !== monthToken || !root.isConnected) return;
    grid.removeAttribute('aria-busy');
    calendar.classList.remove('is-loading');

    const photosOk = photosRes.status === 'fulfilled';
    const data = dashRes.status === 'fulfilled' ? dashRes.value : null;
    const tradesOk = Boolean(data && Array.isArray(data.by_date));
    const photoCounts = new Map();
    if (photosOk) {
      for (const entry of photosRes.value) if (entry && cells.has(entry.date) && entry.count > 0) photoCounts.set(entry.date, entry.count);
    }
    const byDate = tradesOk ? data.by_date : [];
    const tradeRows = new Map();
    for (const entry of byDate) if (entry && cells.has(entry.date) && num(entry.trades) > 0) tradeRows.set(entry.date, entry);

    for (const [date, cell] of cells) {
      const photos = photoCounts.get(date) || 0;
      const row = tradeRows.get(date) || null;
      const extra = [];
      cell.line1.textContent = '';
      cell.line1.className = 'cal-line cal-pnl';
      cell.line2.textContent = '';
      cell.btn.classList.remove('day-plus', 'day-minus');
      if (row) {
        const trades = num(row.trades);
        const pnl = num(row.realized_pnl);
        extra.push(`거래 ${groupDigits(trades)}건`);
        if (pnl !== null) {
          extra.push(`실현손익 ${formatPnl(pnl).text}`);
          const c = formatCompact(pnl);
          cell.line1.textContent = c.text;
          cell.line1.className = `cal-line cal-pnl num ${c.cls}`;
          cell.btn.classList.toggle('day-plus', pnl > 0);
          cell.btn.classList.toggle('day-minus', pnl < 0);
        }
        cell.line2.textContent = `${trades > 99 ? '99+' : trades}건`;
      }
      if (photos) {
        extra.push(`사진 ${groupDigits(photos)}장`);
        // 거래 없이 사진만 있는 날: 거래 수 자리에 작은 점(뜻은 접근성 이름의 '사진 N장'). 거래가 있는 날은 거래 표시가 먼저다.
        if (!row) cell.line2.replaceChildren(h('span', { class: 'cal-dot' }));
      }
      // 사진 또는 거래가 있으면 초록. 어느 한쪽을 못 읽었으면 '없음'이라 단정하지 않는다.
      const has = photos > 0 || Boolean(row);
      cell.btn.classList.toggle('has-records', has);
      cell.btn.classList.toggle('has-trades', Boolean(row));
      if (!has && !(photosOk && tradesOk)) extra.push('기록 유무 확인 필요');
      cell.btn.setAttribute('aria-label', dayLabel(date, extra));
    }

    if (!(photosOk && tradesOk)) {
      const err = !photosOk ? photosRes.reason : dashRes.status === 'rejected' ? dashRes.reason : null;
      calendarStatus.setAttribute('role', 'alert');
      calendarStatus.replaceChildren(
        h('p', { class: 'list-status is-error' }, `달력 표시를 불러오지 못했습니다. ${(err && err.message) || ''}`.trim()),
        h('button', { type: 'button', class: 'btn btn-small', onclick: () => loadMonth() }, '다시 시도'),
      );
    }
    if (tradesOk) {
      monthSum.replaceChildren(...monthSummary(data, byDate).filter(Boolean));
    } else {
      monthSum.replaceChildren(
        h('p', { class: 'list-status', role: 'alert' }, '이 달 합계를 불러오지 못했습니다.'),
        h('button', { type: 'button', class: 'btn', onclick: () => loadMonth() }, '다시 시도'),
      );
    }
  }

  function monthSummary(data, byDate) {
    const t = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
    const range = monthRange(month);
    const title = h('h2', { class: 'section-title' }, `${formatMonth(month)} 합계`);
    if (!(num(t.trades) > 0)) {
      const nodes = [title, h('p', { class: 'hint' }, '이 달에는 거래가 없습니다.')];
      const r = data && data.range ? data.range : {};
      const last = isValidYmd(r.last_date) ? r.last_date : null;
      if (last && monthOf(last) !== month) {
        nodes.push(
          h(
            'button',
            { type: 'button', class: 'btn btn-primary', onclick: () => goTo(last) },
            `최근 거래가 있는 달로 · ${formatMonth(monthOf(last))}`,
          ),
        );
      } else if (!last) {
        nodes.push(h('p', { class: 'hint' }, '아직 거래 기록이 없습니다. ', recordHint()), h('div', { class: 'empty-actions' }, recordButton()));
      }
      return nodes;
    }
    let plus = 0;
    let minus = 0;
    let even = 0;
    for (const entry of byDate) {
      const v = num(entry.realized_pnl);
      if (v === null) continue;
      if (v > 0) plus += 1;
      else if (v < 0) minus += 1;
      else even += 1;
    }
    const dayText =
      plus + minus + even > 0
        ? [`이익 ${plus}일`, `손실 ${minus}일`, even ? `본전 ${even}일` : null].filter(Boolean).join(' · ')
        : NONE;
    const notes = [];
    if (num(t.unconfirmed) > 0) notes.push(`확인 전 거래 ${groupDigits(t.unconfirmed)}건이 들어 있습니다.`);
    const missing = missingNotes(t, { from: range.from, to: range.to }, {
      amount: (n) => `금액 없는 거래 ${n}건은 금액 합계에서 빠졌습니다.`,
      pnl: (n) => `실현손익이 적히지 않은 매도 ${n}건은 실현손익 합계에서 빠졌습니다.`,
    });
    return [
      title,
      h('p', { class: 'summary-label' }, '실현손익'),
      h('p', { class: 'month-pnl' }, pnlNode(num(t.realized_pnl))),
      h(
        'dl',
        { class: 'sum-rows' },
        sumRow('매수 금액', formatWon(num(t.buy_amount))),
        sumRow('매도 금액', formatWon(num(t.sell_amount))),
        sumRow('거래', `${formatCount(num(t.trades))} · 매수 ${formatCount(num(t.buy_count))} · 매도 ${formatCount(num(t.sell_count))}`),
        sumRow('손익 난 날', dayText),
      ),
      notes.length ? h('div', { class: 'notice notice-soft' }, notes.map((text) => h('p', null, text))) : null,
      missing,
      h('a', { class: 'btn btn-block', href: tradesHash({ from: range.from, to: range.to }) }, '이 달 거래 내역 보기'),
    ];
  }

  /** 일 판의 화살표: 보여 주는 달만 바꾼다(고른 날은 그대로). */
  function shiftMonth(delta) {
    const next = addMonths(month, delta);
    if (next === month || !inRangeMonth(next)) return;
    month = next;
    renderCalendar();
    syncRoute();
  }

  // ----- 선택한 날 -----
  function select(date) {
    goTo(date);
  }

  /** 날을 고른다(칸·이전/다음 날·오늘·최근 날짜 단추). 보여 준 날은 renderDay가 그 달의 보던 날로 남긴다. */
  function goTo(date) {
    if (!inRangeDate(date)) return;
    restoreToken += 1;
    restoreState = null;
    paintRestore();
    selected = date;
    selectedIsDefault = false;
    selMonth = monthOf(date);
    if (month !== monthOf(date)) {
      month = monthOf(date);
      renderCalendar();
    } else {
      markSelected();
    }
    syncRoute();
    renderDay();
  }

  function shiftDay(delta) {
    const next = addDays(selected, delta);
    if (next !== selected) goTo(next);
  }

  /** 거래가 바뀌면(추가·수정·삭제·확인) 달력 칸과 합계, 그날 요약을 다시 읽는다. */
  function tradesChanged() {
    loadMonth();
    loadDaySummary();
  }

  const daySum = h('div', { class: 'day-sum' });
  const dayTradeCount = h('p', { class: 'hint', role: 'status' });
  let dayPager = null;

  async function loadDaySummary() {
    const token = dayToken;
    const date = selected;
    let data;
    try {
      data = await getDashboard({ from: date, to: date, scope: 'all' });
    } catch {
      if (token === dayToken) daySum.replaceChildren();
      return;
    }
    if (token !== dayToken) return;
    const t = data && data.totals ? data.totals : {};
    if (!(num(t.trades) > 0)) {
      daySum.replaceChildren();
      return;
    }
    const parts = [
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '거래'), ' ', formatCount(num(t.trades))),
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '매수'), ' ', h('span', { class: 'num' }, formatWon(num(t.buy_amount)))),
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '매도'), ' ', h('span', { class: 'num' }, formatWon(num(t.sell_amount)))),
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '실현손익'), ' ', pnlNode(num(t.realized_pnl))),
    ];
    daySum.replaceChildren(h('p', { class: 'trade-kv day-kv' }, parts));
  }

  function renderTrades() {
    const date = selected;
    dayPager = tradePager({
      query: { date },
      pageSize: 100,
      rowOpts: { showDate: false, confirmable: true },
      onChange: tradesChanged,
      onFirst: (total) => { if (date === selected) dayTradeCount.textContent = typeof total === 'number' ? `${groupDigits(total)}건` : ''; },
      onError: () => { if (date === selected) dayTradeCount.textContent = '조회 실패'; },
      renderEmpty: () => h('p', { class: 'hint' }, '이 날짜에 거래가 없습니다.'),
    });
    // 새 거래는 기록하기(+)에서 이 날짜로 넣는다(F30). 저장하면 화면을 다시 불러와 이 목록에 보인다.
    tradesBox.replaceChildren(
      h('div', { class: 'day-card-head' }, h('div', null, h('h3', { class: 'block-title' }, '이날의 거래'), dayTradeCount)),
      daySum,
      dayPager.el,
    );
    daySum.replaceChildren();
    dayTradeCount.textContent = '불러오는 중…';
    loadDaySummary();
    dayPager.load();
  }

  /** 그날 사진(기록일 기준). 없으면 짧은 안내만 둔다(F19). */
  function renderPhotos() {
    photoToken += 1;
    const token = photoToken;
    photosCount.textContent = '불러오는 중…';
    const pager = captureGrid({
      query: { date: selected, date_basis: PHOTO_BASIS },
      group: 'none',
      onFirst: (total) => {
        if (token === photoToken) photosCount.textContent = `${groupDigits(total)}장`;
      },
      onError: () => { if (token === photoToken) photosCount.textContent = '조회 실패'; },
      renderEmpty: () => h('p', { class: 'hint' }, '이 날짜에 연결된 캡처가 없습니다.'),
    });
    photosList.replaceChildren(pager.el);
    return pager.load();
  }

  /** 그날의 시장 일지. 없으면 짧은 안내와 기록 단추. 시장 일지를 모르는 옛 서버면 카드를 숨긴다. */
  async function renderJournalDay() {
    journalToken += 1;
    const token = journalToken;
    const date = selected;
    const changed = () => loadJournalSoon();
    journalList.replaceChildren(h('p', { class: 'hint', role: 'status' }, '불러오는 중…'));
    let entry = null;
    try {
      const res = await api.listJournal({ from: date, to: date, limit: 1 });
      entry = Array.isArray(res.items) ? res.items.find((item) => item && item.date === date) || null : null;
    } catch (err) {
      if (token !== journalToken) return;
      journalBox.hidden = err.status === 404 || err.status === 405;
      journalList.replaceChildren(h('p', { class: 'hint', role: 'status' }, '시장 일지를 불러오지 못했습니다.'));
      return;
    }
    if (token !== journalToken) return;
    journalBox.hidden = false;
    if (entry) {
      journalList.replaceChildren(journalCard(entry, { showDate: false, tag: 'div', onEdit: (e) => openJournalDialog({ entry: e, onSaved: changed, onDeleted: changed }) }));
      return;
    }
    journalList.replaceChildren(
      h('p', { class: 'hint' }, '이 날짜에 시장 일지가 없습니다.'),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => openJournalDialog({ date, onSaved: changed, onDeleted: changed }) }, '시장 일지 기록'),
    );
  }

  function loadJournalSoon() {
    if (root.isConnected && unit === 'day') renderJournalDay();
  }

  async function renderDay() {
    dayToken += 1;
    dayShownFor = selected;
    // 일 화면에 실제로 보여 준 확정된 날을 그 달에서 마지막으로 보던 날로 남긴다(직접 고른 날, 자동으로 정한
    // 최근 기록일·대체일, 날짜 링크). 처음 연 기본 '오늘'과 조회 중·실패로 아직 정하지 못한 상태는 남기지 않는다.
    if (unit === 'day' && !selectedIsDefault && !restoreState) rememberDate(selected);
    dayTitle.textContent = formatDateLong(selected);
    renderTrades();
    renderJournalDay();
    await renderPhotos();
  }

  // 다른 곳에서 사진·거래가 바뀌면(추가·수정·삭제) 지금 단계의 초록 표시와 종합을 다시 읽는다.
  const stopData = onDataChange(() => {
    if (!root.isConnected) {
      stopData();
      return;
    }
    loadFirstYear();
    if (unit === 'day') {
      loadMonth();
      loadDaySummary();
      renderJournalDay();
      return;
    }
    if (unit === 'all') {
      loadAll();
      return;
    }
    if (unit === 'month') loadMonthBoard();
    else loadYearBoard();
    loadPeriodSum();
  });

  // 기록이 있는 첫 해(앱 제보 33): 월·년 판의 ‹ 단추와 년 판의 범위를 정한다. 기다리지 않고 따로 읽는다.
  loadFirstYear();

  // ----- 처음 그리기 -----
  renderMode();
  if (legacyQuery) syncRoute(); // 예전 view·basis 쿼리를 주소에서 지운다(날짜·단계는 그대로).
  if (unit === 'month') {
    paintMonthRange();
    stage.show(monthBoard.el);
    loadPeriodSum();
    return;
  }
  if (unit === 'year') {
    paintYearRange();
    stage.show(yearBoard.el);
    loadPeriodSum();
    return;
  }
  if (unit === 'all') {
    stage.show(allBoard);
    loadAll();
    return;
  }
  if (selMonth !== monthOf(selected)) {
    // 달에 들어갔지만 날짜를 정하기 전에 다시 그려졌다: 그 달을 보이고 같은 규칙으로 다시 찾는다.
    // 정하는 동안(조회 중)에는 아래 상세의 이전 날을 새 이력으로 남기지 않는다.
    month = selMonth;
    restoreState = 'pending';
    renderCalendar();
    paintRestore();
    stage.show(calendar);
    renderDay();
    resolveMonthDate(selMonth);
    return;
  }
  renderCalendar();
  stage.show(calendar);
  await renderDay();
}
