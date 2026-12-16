// 홈(#/home, 첫 화면): 요약 / 통계 / 보유 전환. 로고·제보·설정은 공통 상단 바에 있다.
// 요약: 맨 위에 실현손익을 가장 큰 숫자로, 확인 전·빠진 값 안내, 월별 막대, 종목별·날짜별 목록, 최근 거래, 캡처.
// 계약: docs/api-contract.md "거래와 대시보드", "통계·보유·내보내기", "화면 구조". 합계는 서버 값 그대로, null은 '—'.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { getCalendarOverview, getDashboard, getInstrumentMap } from './state.js';
import { NONE, formatCount, formatPercent, formatPnl, formatWon, groupDigits, isNum } from './format.js';
import { addMonths, formatDateWeekday, formatMonth, isValidYmd, parseMonth, todayYmd } from './dates.js';
import { currentMonth, currentYear, monthRange, pastMonth, pastYear, periodStepper, yearRange } from './period-step.js';
import { openTradeDialog, pnlNode, tradeRow } from './trades.js';
import { svg } from './charts.js';
import { dataTable } from './table.js';
import { instrumentHash } from './view-instruments.js';
import { missingNotes, tradesHash } from './view-trades.js';
import { renderStats } from './view-stats.js';
import { categoryCostTotals, renderHoldings } from './view-holdings.js';
import { icon } from './icons.js';
import { attachSegmentSwipe, makeLinkPressable, makePressable, recordButton, recordHint } from './components.js';
import { updateBand } from './app-update.js';
import { moveBand } from './server-move.js';
import { dividendsHash } from './view-dividends.js';
import { incomeNode } from './dividends.js';
import { loadQuestionIssues, questionCard } from './issues.js';
import { journalGlance, openJournalDialog } from './journal.js';

const WELCOME_KEY = 'moa-welcome-dismissed';
// 홈만의 기간 칩(계약 F32). 공용 PERIODS(거래 내역)는 그대로 둔다.
// 'month'는 이번 달, 'm'은 고른 달(month=YYYY-MM), 'y'는 고른 해(year=YYYY).
const HOME_PERIODS = [
  ['all', '전체'],
  ['month', '이번 달'],
  ['m', '월별'],
  ['y', '연도별'],
];
const CHART_MONTHS = 24;
const DASH_VIEWS = [
  ['summary', '요약'],
  ['stats', '통계'],
  ['holdings', '보유'],
];
export const HOME_VIEW_KEYS = DASH_VIEWS.map(([key]) => key);

/** period: 'all'|'month' 또는 {key: 'm', month}·{key: 'y', year}. */
export function dashboardHash(period, scope, view = 'summary') {
  const p = typeof period === 'string' ? { key: period } : period || { key: 'all' };
  const q = new URLSearchParams();
  if (view !== 'summary') q.set('view', view);
  if (p.key === 'month') q.set('period', 'month');
  else if (p.key === 'm' && p.month) {
    q.set('period', 'm');
    q.set('month', p.month);
  } else if (p.key === 'y' && p.year) {
    q.set('period', 'y');
    q.set('year', p.year);
  }
  if (scope === 'confirmed') q.set('scope', 'confirmed');
  const s = q.toString();
  return s ? `#/home?${s}` : '#/home';
}

function num(n) {
  return isNum(n) ? n : null;
}

const moneyCols = [
  { label: '매수', cls: 'num', cell: (r) => formatWon(num(r.buy_amount)) },
  { label: '매도', cls: 'num', cell: (r) => formatWon(num(r.sell_amount)) },
  { label: '실현손익', cls: 'num', cell: (r) => pnlNode(num(r.realized_pnl), '', r.return_rate) },
];

// ---------- 월별 막대 ----------

function monthLabel(month, sameYear) {
  const p = parseMonth(month);
  if (!p) return month;
  return sameYear ? `${p.m}월` : `${String(p.y).slice(2)}.${String(p.m).padStart(2, '0')}`;
}

/** 첫 달부터 마지막 달까지 빠진 달을 빈 칸(막대 없음)으로 채워 시간 간격을 맞춘다. 값은 만들지 않는다. */
function fillMonths(months) {
  if (!months.length) return [];
  const byKey = new Map(months.map((m) => [m.month, m]));
  const out = [];
  const last = months[months.length - 1].month;
  for (let key = months[0].month; out.length < 1200; key = addMonths(key, 1)) {
    out.push(byKey.get(key) || { month: key, buy_amount: null, sell_amount: null });
    if (key === last) break;
  }
  return out;
}

function monthChart(byMonth) {
  const months = fillMonths(byMonth.filter((m) => parseMonth(m.month)));
  const shown = months.slice(-CHART_MONTHS);
  let max = 0;
  for (const m of shown) {
    for (const v of [m.buy_amount, m.sell_amount]) if (isNum(v) && v > max) max = v;
  }
  if (!shown.length || max <= 0) {
    return h('p', { class: 'hint' }, '금액이 적힌 거래가 없어 막대를 그리지 않았습니다.');
  }

  const W = 320;
  const H = 170;
  const padX = 6;
  const top = 8;
  const bottom = 24;
  const plotH = H - top - bottom;
  const n = shown.length;
  const slot = (W - padX * 2) / n;
  const barW = Math.max(2, Math.min(18, slot * 0.36));
  const sameYear = new Set(shown.map((m) => m.month.slice(0, 4))).size === 1;
  const labelEvery = Math.ceil(n / 8);

  const root = svg('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': '월별 매수·매도 금액 막대 그래프. 같은 값을 아래 표로 볼 수 있습니다.',
    focusable: 'false',
  });
  root.append(
    svg('line', { class: 'chart-grid', x1: padX, x2: W - padX, y1: top, y2: top }),
    svg('line', { class: 'chart-grid', x1: padX, x2: W - padX, y1: top + plotH / 2, y2: top + plotH / 2 }),
    svg('line', { class: 'chart-axis', x1: padX, x2: W - padX, y1: top + plotH, y2: top + plotH }),
  );

  const bar = (value, x, cls, title) => {
    if (!isNum(value) || value <= 0) return null;
    const hgt = Math.max(1.5, (value / max) * plotH);
    return svg(
      'rect',
      { class: cls, x: x.toFixed(2), y: (top + plotH - hgt).toFixed(2), width: barW.toFixed(2), height: hgt.toFixed(2), rx: 1.5 },
      svg('title', null, title),
    );
  };

  shown.forEach((m, i) => {
    const cx = padX + slot * (i + 0.5);
    const name = formatMonth(m.month);
    const buy = bar(m.buy_amount, cx - barW - 1, 'bar-buy', `${name} 매수 ${formatWon(m.buy_amount)}`);
    const sell = bar(m.sell_amount, cx + 1, 'bar-sell', `${name} 매도 ${formatWon(m.sell_amount)}`);
    if (buy) root.append(buy);
    if (sell) root.append(sell);
    if (i % labelEvery === 0 || i === n - 1) {
      root.append(svg('text', { class: 'chart-label', x: cx.toFixed(2), y: H - 7, 'text-anchor': 'middle' }, monthLabel(m.month, sameYear)));
    }
  });

  return h(
    'div',
    { class: 'chart' },
    h(
      'p',
      { class: 'chart-legend' },
      h('span', { class: 'swatch swatch-buy', 'aria-hidden': 'true' }),
      '매수',
      h('span', { class: 'swatch swatch-sell', 'aria-hidden': 'true' }),
      '매도',
    ),
    root,
    h(
      'p',
      { class: 'hint' },
      `가장 높은 막대 ${formatWon(max)}.`,
      months.length > shown.length ? ` 막대는 최근 ${CHART_MONTHS}개월만 그렸습니다.` : '',
    ),
  );
}

// ---------- 화면 조각 ----------

const ROW_LIMIT = 6;
const RECENT_LIMIT = 5;

function notice(text, action) {
  return h('div', { class: 'notice notice-row' }, h('p', null, text), action || null);
}

/** 캡처가 한 장도 없을 때 홈 맨 위: 이 앱의 주 기능(올리면 자동으로 채워짐)을 먼저 알린다. 입구는 기록하기(+) 하나(F30). */
function firstCaptureCard() {
  return h(
    'section',
    { class: 'card first-capture' },
    h('span', { class: 'empty-icon', 'aria-hidden': 'true' }, icon('image')),
    h('div', { class: 'first-capture-text' }, h('p', { class: 'section-title' }, '캡처를 올리면 거래가 자동으로 채워집니다'), h('p', { class: 'hint' }, '체결 내역 화면을 캡처해 올리면 날짜·종목·거래를 읽습니다. ', recordHint('에서 캡처를 올리세요.'))),
    recordButton('btn btn-primary btn-block'),
  );
}

function section(title, ...children) {
  return h('section', { class: 'card dash-section' }, h('h2', { class: 'section-title' }, title), ...children);
}

/**
 * 주소의 기간 → {key, month, year, fixed}. 형식이 틀리거나 미래면 이번 달·올해로 고친다(fixed).
 * 옛 주소: period=year는 올해 연도별, period=3m은 전체.
 */
function readHomePeriod(params, today) {
  const asked = params.get('period');
  if (asked === 'month') return { key: 'month', fixed: false };
  if (asked === 'm') {
    const month = pastMonth(params.get('month'), today);
    return { key: 'm', month: month || currentMonth(today), fixed: !month };
  }
  if (asked === 'y') {
    const year = pastYear(params.get('year'), today);
    return { key: 'y', year: year || currentYear(today), fixed: !year };
  }
  if (asked === 'year') return { key: 'y', year: currentYear(today), fixed: true };
  return { key: 'all', fixed: asked !== null };
}

function homeRange(p, today) {
  if (p.key === 'month') return monthRange(currentMonth(today));
  if (p.key === 'm') return monthRange(p.month);
  if (p.key === 'y') return yearRange(p.year);
  return { from: '', to: '' };
}

/** 칩을 눌렀을 때의 기간: 지금 고른 것이면 그대로, 처음 고르면 이번 달·올해. */
function chipPeriod(key, current, today) {
  if (key === current.key) return current;
  if (key === 'm') return { key, month: currentMonth(today) };
  if (key === 'y') return { key, year: currentYear(today) };
  return { key };
}

/** 배당금 주소(F33): 홈에서 고른 범위 그대로. 이번 달은 그 달의 월별로 연다. kind(F34)를 주면 그 종류만. */
function dividendsLink(period, kind, today = todayYmd()) {
  const p = typeof period === 'string' ? { key: period } : period || { key: 'all' };
  if (p.key === 'month') return dividendsHash({ period: 'm', month: currentMonth(today), kind });
  if (p.key === 'm') return dividendsHash({ period: 'm', month: p.month, kind });
  if (p.key === 'y') return dividendsHash({ period: 'y', year: p.year, kind });
  return dividendsHash({ kind });
}

/**
 * 거래가 없을 때 배당금·이자만 따로 한 줄(F24·F34). 둘 다 값이 없으면(옛 서버·기록 없음) 없다.
 * 끝의 금액은 받은 돈의 합이고, 아래 줄에 배당금·이자를 나눠 보인다.
 */
function dividendRowCard(t, period) {
  if (!t) return null;
  const dividend = num(t.dividend_amount);
  const interest = num(t.interest_amount);
  if (!isNum(dividend) && !isNum(interest)) return null;
  const parts = [];
  if (isNum(dividend)) parts.push(['배당금 ', incomeNode(dividend)]);
  if (isNum(interest)) parts.push(['이자 ', incomeNode(interest)]);
  const sub = isNum(interest)
    ? parts.flatMap((part, i) => (i ? [' · ', ...part] : part))
    : isNum(num(t.dividends))
      ? `${groupDigits(t.dividends)}건 · 실현손익과 따로 모읍니다`
      : '실현손익과 따로 모읍니다';
  return h(
    'section',
    { class: 'card list-card' },
    makeLinkPressable(h(
      'a',
      { class: 'row-link has-avatar', href: dividendsLink(period) },
      h('span', { class: 'row-avatar div-avatar', 'aria-hidden': 'true' }, '배당'),
      h(
        'span',
        { class: 'row-main' },
        h('span', { class: 'row-title' }, 'interest_amount' in t ? '배당·이자' : '배당금'),
        h('span', { class: 'row-sub' }, ...(Array.isArray(sub) ? sub : [sub])),
      ),
      h('span', { class: 'row-end' }, h('span', { class: 'row-end-main num' }, incomeNode((dividend || 0) + (interest || 0)))),
    )),
  );
}

/**
 * 요약 카드의 시장 일지 칸(앱 제보 38): 배당금·이자 칸과 같은 모양. 가장 최근 일지의 날짜와 오늘의 손익(없으면 코스피 등락률).
 * 누르면 시장 일지 목록. 일지가 없으면 `기록하기`(오늘 날짜로 시트). 옛 서버거나 읽지 못하면 칸을 숨긴 채 둔다.
 */
function journalTile() {
  const title = h('dt', null, '시장 일지');
  const value = h('dd');
  const tile = h('div', { class: 'sum-row sum-journal', hidden: true }, title, value);
  api
    .listJournal({ limit: 1 })
    .then((res) => {
      const items = res && Array.isArray(res.items) ? res.items.filter((item) => item && typeof item.date === 'string') : [];
      const total = res && isNum(res.total) ? res.total : items.length;
      if (!items.length) {
        value.replaceChildren(
          h(
            'button',
            { type: 'button', class: 'sum-link sum-link-btn', 'aria-label': '시장 일지 기록하기', onclick: () => openJournalDialog({ onSaved: () => { location.hash = '#/journal'; } }) },
            '기록하기',
          ),
        );
      } else {
        const { date, value: glance } = journalGlance(items[0]);
        title.textContent = `시장 일지 (${groupDigits(total)}건)`;
        value.replaceChildren(
          h(
            'a',
            { class: 'sum-link sum-journal-link', href: '#/journal', 'aria-label': `시장 일지 ${date}${glance ? ` ${glance.text}` : ''}` },
            h(
              'span',
              { class: 'sum-journal-text' },
              h('span', { class: 'sum-journal-date' }, date),
              glance ? h('span', { class: `num ${glance.cls}` }, glance.text) : null,
            ),
          ),
        );
      }
      makeLinkPressable(tile, value.firstElementChild);
      tile.hidden = false;
    })
    .catch(() => {});
  return tile;
}

/**
 * 요약 카드 아래 "보유 매수금액"(0.24.4, 앱 제보 65): 지금 보유한 종목의 원가를 ETF·개별주로 나눠 보인다.
 * 종목 지도(오늘 기준, 홈과 같은 scope)의 값을 더하기만 한다(categoryCostTotals). 보유가 없거나 옛 서버·실패면 숨긴 채 둔다.
 * 카드 전체로 홈 '보유' 보기 이동(0.24.6, 앱 제보 68). 글씨 없는 기본 링크로 키보드·낭독기 진입점을 유지한다.
 */
function holdingCostCard(scope, holdingsHref) {
  const go = () => {
    location.hash = holdingsHref;
  };
  const card = h('section', { class: 'card hold-cost', 'aria-labelledby': 'hold-cost-title', hidden: true });
  makePressable(card, go);
  getInstrumentMap({ scope })
    .then((res) => {
      const sums = categoryCostTotals(res && res.items);
      if (!sums) return;
      const money = (bucket) => (bucket.count === 0 ? formatWon(0) : isNum(bucket.cost) ? formatWon(bucket.cost) : NONE);
      const row = (label, bucket, cls = '') =>
        h('div', { class: `sum-row ${cls}`.trim() }, h('dt', null, label), h('dd', { class: 'num' }, money(bucket)));
      const unknown = sums.total.unknown;
      card.replaceChildren(
        h(
          'div',
          { class: 'hold-cost-head' },
          h('h2', { id: 'hold-cost-title', class: 'section-title' }, '보유 매수금액'),
        ),
        h(
          'dl',
          { class: 'sum-rows hold-cost-rows' },
          row('ETF 매수금액 합계', sums.etf),
          row('개별주 매수금액 합계', sums.stock),
          row('합계', sums.total, 'hold-cost-total'),
        ),
        h(
          'p',
          { class: 'hint' },
          '지금 보유한 종목의 원가입니다. 증권사 기준 맞춤을 반영하며 사고팔면 바로 바뀝니다.',
          unknown > 0 ? ` 원가를 모르는 종목 ${groupDigits(unknown)}개는 빠졌습니다.` : '',
        ),
        h('a', { class: 'hold-cost-link', href: holdingsHref, 'aria-label': '보유 추정 보기' }),
      );
      card.hidden = false;
    })
    .catch(() => {});
  return card;
}

/**
 * 요약 카드의 월별 투자수익 칸(0.23.2, 앱 제보 46): 시장 일지 칸 바로 옆, 같은 모양. 가장 최근 달과 그 금액(formatPnl 색).
 * 기록이 없으면 `기록하기`. 어느 쪽이든 칸을 누르면 월별 투자수익 목록(#/monthly). 옛 서버거나 읽지 못하면 칸을 숨긴 채 둔다.
 */
function monthlyTile() {
  const title = h('dt', null, '월별 투자수익');
  const value = h('dd');
  const tile = h('div', { class: 'sum-row sum-monthly', hidden: true }, title, value);
  api
    .listMonthly({ order: 'desc' })
    .then((res) => {
      const items = res && Array.isArray(res.items) ? res.items.filter((item) => item && typeof item.month === 'string' && isNum(item.amount)) : [];
      const total = res && isNum(res.total) ? res.total : items.length;
      if (!items.length) {
        value.replaceChildren(h('a', { class: 'sum-link', href: '#/monthly', 'aria-label': '월별 투자수익 기록하기' }, '기록하기'));
      } else {
        const latest = items[0];
        const pnl = formatPnl(latest.amount);
        title.textContent = `월별 투자수익 (${groupDigits(total)}건)`;
        value.replaceChildren(
          h(
            'a',
            { class: 'sum-link sum-journal-link', href: '#/monthly', 'aria-label': `월별 투자수익 ${formatMonth(latest.month)} ${pnl.text}` },
            h(
              'span',
              { class: 'sum-journal-text' },
              h('span', { class: 'sum-journal-date' }, formatMonth(latest.month)),
              h('span', { class: `num ${pnl.cls}` }, pnl.text),
            ),
          ),
        );
      }
      makeLinkPressable(tile, value.firstElementChild);
      tile.hidden = false;
    })
    .catch(() => {});
  return tile;
}

/** 시장 일지·매매 노트로 가는 줄. 홈의 모든 보기 아래에 있다. 평가 기준 수익은 실현손익과 따로 적는다.
 * 월별 투자수익 줄(0.23.0)은 0.23.2(앱 제보 46)부터 요약 카드의 칸으로 옮겼다. */
function journalLink() {
  return h(
    'section',
    { class: 'card list-card journal-link' },
    makeLinkPressable(h(
      'a',
      { class: 'row-link has-avatar', href: '#/journal' },
      h('span', { class: 'row-avatar div-avatar', 'aria-hidden': 'true' }, '일지'),
      h(
        'span',
        { class: 'row-main' },
        h('span', { class: 'row-title' }, '시장 일지'),
        h('span', { class: 'row-sub' }, '코스피·코스닥 지수와 오늘·누적 수익(평가 기준, 직접 입력)'),
      ),
    )),
    makeLinkPressable(h('a', { class: 'row-link has-avatar', href: '#/notes' },
      h('span', { class: 'row-avatar notes-avatar', 'aria-hidden': 'true' }, icon('notebook', { size: 22 })),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, '매매 노트'),
        h('span', { class: 'row-sub' }, '나의 매매 원칙과 전략을 색으로 정리해요'),
      ),
    )),
  );
}

function welcomeDismissed() {
  try {
    return localStorage.getItem(WELCOME_KEY) === '1';
  } catch {
    return false;
  }
}

/** 처음 오셨나요?(F26): 닫으면 이 기기에 기억한다. 저장소를 못 쓰면 이번 화면에서만 닫힌다. */
function welcomeCard() {
  if (welcomeDismissed()) return null;
  const titleId = 'welcome-title';
  const card = h(
    'section',
    { class: 'card welcome-card', 'aria-labelledby': titleId },
    h('h2', { class: 'section-title', id: titleId }, '처음 오셨나요?'),
    h(
      'ol',
      { class: 'welcome-steps' },
      h('li', null, '캡처 올리기 또는 갤럭시 앱 연결'),
      h('li', null, '자동 인식 결과 확인'),
      h('li', null, '대시보드·달력에서 보기'),
    ),
  );
  const closeBtn = h('button', { type: 'button', class: 'btn' }, '닫기');
  closeBtn.addEventListener('click', () => {
    try {
      localStorage.setItem(WELCOME_KEY, '1');
    } catch {
      // 저장소를 못 쓰면 이번 화면에서만 닫는다.
    }
    const next = card.parentElement && card.parentElement.querySelector('.dash-views a');
    card.remove();
    if (next) next.focus();
  });
  card.append(h('div', { class: 'welcome-actions' }, h('a', { class: 'btn btn-primary', href: '#/help' }, '사용 안내'), closeBtn));
  return card;
}

/** 처음 limit줄만 보이고 '모두 보기'로 펼치는 줄 목록. */
function limitedRows(rows, render, unit, limit = ROW_LIMIT) {
  const list = h('div', { class: 'row-list' });
  const box = h('div', { class: 'table-box' }, list);
  const show = (all) => {
    list.replaceChildren(...(all ? rows : rows.slice(0, limit)).map(render));
    if (!all && rows.length > limit) {
      const more = h('button', { type: 'button', class: 'btn btn-block' }, `모두 보기 (${groupDigits(rows.length)}${unit})`);
      more.addEventListener('click', () => {
        more.remove();
        show(true);
      });
      box.append(more);
    }
  };
  show(false);
  return box;
}

// ---------- 총수익(앱 제보 32) ----------

/** 실현손익 + 배당금 + 이자. 값이 있는 것만 더하고 셋 다 없으면 null. */
function totalReturn(t) {
  const parts = [num(t.realized_pnl), num(t.dividend_amount), num(t.interest_amount)].filter(isNum);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

/** 총수익을 고를 수 있는 해(최근 해부터): 거래가 있는 해와 배당금·이자가 있는 해. 읽지 못하면 빈 목록. */
async function totalYears() {
  const [overview, dividends] = await Promise.all([
    getCalendarOverview('year', '').catch(() => null),
    api.dividendSummary({}).catch(() => null),
  ]);
  const years = new Set();
  const yearOk = (y) => typeof y === 'string' && /^[0-9]{4}$/.test(y);
  if (overview && Array.isArray(overview.items)) {
    for (const row of overview.items) if (row && yearOk(row.period) && num(row.trades) > 0) years.add(row.period);
  }
  if (dividends && Array.isArray(dividends.by_year)) {
    for (const row of dividends.by_year) if (row && yearOk(row.year)) years.add(row.year);
  }
  return [...years].sort().reverse();
}

/**
 * 요약 카드 아래의 총수익 칸. 기간 선택(누적·해, 홈 기간이 달이면 그 달)으로 이 칸만 바꾼다.
 * 옛 서버(totals에 dividend_amount 없음)면 칸이 없다.
 */
function totalReturnTile(t, period, scope) {
  if (!('dividend_amount' in t)) return null;
  const own = period.key === 'y' ? String(period.year) : period.key === 'all' ? 'all' : 'this';
  const totals = new Map([[own, t]]);
  const selectId = uid('total-period');
  const options = (years) => {
    const list = [];
    if (own === 'this') list.push(['this', formatMonth(period.key === 'm' ? period.month : currentMonth(todayYmd()))]);
    list.push(['all', '누적']);
    const ys = own !== 'all' && own !== 'this' && !years.includes(own) ? [...years, own].sort().reverse() : years;
    for (const y of ys) list.push([y, `${y}년`]);
    return list.map(([value, label]) => h('option', { value }, label));
  };
  const select = h('select', { id: selectId, class: 'input total-period' }, options([]));
  select.value = own;
  const value = h('p', { class: 'sum-total-value', 'aria-live': 'polite' });
  const parts = h('dl', { class: 'sum-total-parts' });
  const status = h('p', { class: 'hint', role: 'status' });
  let token = 0;

  function paint(row) {
    if (!row) {
      value.replaceChildren(pnlNode(null));
      parts.replaceChildren();
      return;
    }
    value.replaceChildren(pnlNode(totalReturn(row)));
    // 실현손익 아래에 배당금·이자를 한 줄씩(앱 제보 35)
    const line = (term, node) => h('div', { class: 'sum-total-part' }, h('dt', null, term), h('dd', { class: 'num' }, node));
    parts.replaceChildren(
      ...[
        line('실현손익', pnlNode(num(row.realized_pnl))),
        line('배당금', incomeNode(num(row.dividend_amount))),
        'interest_amount' in row ? line('이자', incomeNode(num(row.interest_amount))) : null,
      ].filter(Boolean),
    );
  }

  async function show(key) {
    const mine = ++token;
    status.textContent = '';
    if (totals.has(key)) {
      paint(totals.get(key));
      return;
    }
    value.replaceChildren(pnlNode(null));
    parts.replaceChildren();
    status.textContent = '불러오는 중…';
    try {
      const range = key === 'all' ? {} : yearRange(key);
      const data = await getDashboard({ from: range.from, to: range.to, scope });
      if (mine !== token) return;
      const row = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
      totals.set(key, row);
      status.textContent = '';
      paint(row);
    } catch (err) {
      if (mine !== token) return;
      paint(null);
      status.textContent = `총수익을 불러오지 못했습니다. ${(err && err.message) || ''}`.trim();
    }
  }

  select.addEventListener('change', () => show(select.value));
  paint(t);
  totalYears().then((years) => {
    const current = select.value;
    select.replaceChildren(...options(years));
    select.value = current;
  });

  return h(
    'div',
    { class: 'sum-total', role: 'group', 'aria-labelledby': `${selectId}-label` },
    h(
      'div',
      { class: 'sum-total-head' },
      h('label', { id: `${selectId}-label`, class: 'sum-total-label', for: selectId }, '총수익'),
      select,
    ),
    value,
    parts,
    h('p', { class: 'hint' }, '실현손익·배당금·이자를 더한 값입니다.'),
    status,
  );
}

/** 맨 위 카드: 실현손익(가장 큰 숫자)과 매수·매도 금액, 거래 수, 종목 수, 거래 내역. 새 기록은 기록하기(+)에서(F30). */
function summaryCard(t, listHash, period, scope) {
  const buyCount = num(t.buy_count);
  const sellCount = num(t.sell_count);
  let pnlHint;
  if (isNum(t.realized_pnl)) pnlHint = '매도 거래에 적힌 실현손익을 더한 값입니다.';
  else if (sellCount === 0) pnlHint = '이 기간에는 매도 거래가 없습니다.';
  else pnlHint = '매도 거래에 실현손익이 적혀 있지 않습니다.';

  const tile = (label, value, control = null) => {
    const row = h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', null, value));
    return control ? makeLinkPressable(row, control) : row;
  };
  const tradeText = formatCount(num(t.trades));
  // 거래 수를 누르면 같은 기간의 거래 내역으로 간다.
  const tradeValue = num(t.trades) > 0 ? h('a', { class: 'sum-link', href: listHash, 'aria-label': `거래 ${tradeText} 내역 보기` }, tradeText) : tradeText;
  const incomeTile = (label, amount, kind) => {
    const link = h('a', { class: 'sum-link num', href: dividendsLink(period, kind), 'aria-label': `${label} ${formatWon(amount)} 목록 보기` }, incomeNode(amount));
    return tile(label, link, link);
  };

  return h(
    'section',
    { class: 'card summary', 'aria-label': '요약' },
    h('p', { class: 'summary-label' }, '실현손익'),
    h('p', { class: 'summary-hero' }, pnlNode(num(t.realized_pnl))),
    h('p', { class: 'hint' }, pnlHint),
    h(
      'dl',
      { class: 'sum-rows' },
      tile('매수 금액', h('span', { class: 'num' }, formatWon(num(t.buy_amount)))),
      tile('매도 금액', h('span', { class: 'num' }, formatWon(num(t.sell_amount)))),
      tile(`거래 (매수 ${isNum(buyCount) ? groupDigits(buyCount) : NONE} · 매도 ${isNum(sellCount) ? groupDigits(sellCount) : NONE})`, tradeValue, num(t.trades) > 0 ? tradeValue : null),
      tile('종목', formatCount(num(t.instruments), '개')),
      // 배당금(F24): 실현손익과 따로. 받은 돈이므로 손익과 같은 색(0.23.4 제보 49). 옛 서버(값 없음)면 칸이 없다.
      isNum(t.dividend_amount)
        ? incomeTile(
            isNum(num(t.dividends)) ? `배당금 (${groupDigits(t.dividends)}건)` : '배당금',
            t.dividend_amount, 'dividend',
          )
        : null,
      // 이자(F34): 값이 있을 때만 배당금 옆에. 누르면 같은 기간의 이자만.
      isNum(t.interest_amount)
        ? incomeTile(
            isNum(num(t.interest)) ? `이자 (${groupDigits(t.interest)}건)` : '이자',
            t.interest_amount, 'interest',
          )
        : null,
      journalTile(),
      monthlyTile(),
    ),
    totalReturnTile(t, period, scope),
    h(
      'div',
      { class: 'hero-actions' },
      h('a', { class: 'btn', href: listHash }, '거래 내역'),
    ),
  );
}

/** 종목 한 줄. 종목 없는 거래도 눌러서 그 거래 내역으로 간다. */
function instrumentRow(row, listQuery) {
  const name = typeof row.name === 'string' && row.name ? row.name : null;
  return makeLinkPressable(h(
    'a',
    { class: 'row-link has-avatar', href: name ? instrumentHash(name) : tradesHash({ ...listQuery, no_instrument: true }) },
    h('span', { class: `row-avatar${name ? ' instrument-avatar' : ''}`, 'aria-hidden': 'true' }, name ? [...name][0] : '?'),
    h(
      'span',
      { class: 'row-main' },
      h('span', { class: `row-title${name ? '' : ' is-missing'}` }, name || '종목 없음'),
      h('span', { class: 'row-sub' }, `거래 ${formatCount(num(row.trades))} · 매수 ${formatWon(num(row.buy_amount))}`),
    ),
    h(
      'span',
      { class: 'row-end' },
      h('span', { class: 'row-end-main' }, pnlNode(num(row.realized_pnl), '', row.return_rate)),
      h('span', { class: 'row-end-sub' }, `매도 ${formatWon(num(row.sell_amount))}`),
    ),
  ));
}

function dateRow(d) {
  const hasSell = num(d.sell_count) > 0;
  const realized = hasSell ? pnlNode(num(d.realized_pnl)) : null;
  if (realized && isNum(d.realized_pnl) && isNum(d.return_rate)) realized.append(` (${formatPercent(d.return_rate, 2)})`);
  const amountRow = (label, value) => h('span', { class: 'dash-date-amount' },
    h('span', null, label), h('span', { class: 'dash-date-money num' }, formatWon(num(value))));
  return makeLinkPressable(h(
    'a',
    { class: 'row-link dash-date-row', href: `#/calendar?date=${d.date}` },
    h('span', { class: 'dash-date-heading' },
      h('span', { class: 'row-title' }, formatDateWeekday(d.date)),
      realized ? h('span', { class: 'row-end-main dash-date-pnl' }, realized) : null,
    ),
    h('span', { class: 'row-sub dash-date-count' }, `거래 ${formatCount(num(d.trades))}`),
    h('span', { class: 'dash-date-amounts' },
      num(d.buy_count) > 0 ? amountRow('매수', d.buy_amount) : null,
      hasSell ? amountRow('매도', d.sell_amount) : null,
    ),
  ));
}

function capturesRow(assets) {
  if (!assets || typeof assets !== 'object' || !isNum(assets.total) || assets.total === 0) return null;
  const parts = [];
  if (isNum(assets.needs_review) && assets.needs_review > 0) parts.push(`확인 필요 ${groupDigits(assets.needs_review)}`);
  if (isNum(assets.undated) && assets.undated > 0) parts.push(`날짜 없음 ${groupDigits(assets.undated)}`);
  if (isNum(assets.analysis_pending) && assets.analysis_pending > 0) parts.push(`인식 대기 ${groupDigits(assets.analysis_pending)}`);
  return h(
    'section',
    { class: 'card list-card' },
    makeLinkPressable(h(
      'a',
      { class: 'row-link has-avatar', href: '#/captures' },
      h('span', { class: 'row-avatar', 'aria-hidden': 'true' }, icon('captures', { size: 22 })),
      h(
        'span',
        { class: 'row-main' },
        h('span', { class: 'row-title' }, `캡처 ${groupDigits(assets.total)}장`),
        h('span', { class: 'row-sub' }, parts.length ? parts.join(' · ') : '모두 정리했습니다.'),
      ),
    )),
  );
}

function emptyAll(assets, t = null, period = 'all') {
  return h(
    'div',
    { class: 'dash-body' },
    h(
      'div',
      { class: 'empty dash-empty' },
      h('span', { class: 'empty-icon' }, icon('instruments')),
      h('p', { class: 'empty-title' }, '캡처를 올리면 거래가 자동으로 채워집니다'),
      h('p', null, '체결 내역 화면을 캡처해 올리면 날짜·종목·거래를 읽습니다. 캡처 없이 직접 입력할 수도 있습니다. ', recordHint()),
      h('div', { class: 'empty-actions' }, recordButton()),
    ),
    capturesRow(assets),
    dividendRowCard(t, period),
  );
}

function skeleton() {
  return h(
    'div',
    { class: 'skeleton', 'aria-busy': 'true' },
    h('span', { class: 'visually-hidden' }, '불러오는 중'),
    h('div', { class: 'sk sk-card' }),
    h('div', { class: 'sk sk-card' }),
  );
}

// ---------- 화면 ----------

export async function renderDashboard(container, route, ctx) {
  const params = route.params;
  const view = HOME_VIEW_KEYS.includes(params.get('view')) ? params.get('view') : 'summary';
  const today = todayYmd();
  const period = readHomePeriod(params, today);
  const scope = params.get('scope') === 'confirmed' ? 'confirmed' : 'all';
  const range = homeRange(period, today);
  // 틀린 값·미래·옛 주소는 고친 주소로 바꿔 둔다(뒤로 가기에 남기지 않는다).
  if (period.fixed && ctx.replaceRoute) ctx.replaceRoute(dashboardHash(period, scope, view));

  const selectView = (next) => {
    if (!HOME_VIEW_KEYS.includes(next) || next === view) return;
    return ctx.go(dashboardHash(period, scope, next));
  };
  const viewNav = h(
    'nav',
    { class: 'segmented segmented-fill seg-3 dash-views', 'aria-label': '홈 보기' },
    DASH_VIEWS.map(([key, label]) => h('a', {
      class: 'seg-btn', href: dashboardHash(period, scope, key), 'aria-current': key === view ? 'page' : null,
      onclick: (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); selectView(key);
      },
    }, label)),
  );
  const chips = h(
    'nav',
    { class: 'segmented segmented-fill', 'aria-label': '기간' },
    HOME_PERIODS.map(([key, label]) =>
      h('a', { class: 'seg-btn', href: dashboardHash(chipPeriod(key, period, today), scope, view), 'aria-current': key === period.key ? 'true' : null }, label)),
  );
  const stepper =
    period.key === 'm' || period.key === 'y'
      ? periodStepper({
          unit: period.key === 'm' ? 'month' : 'year',
          value: period.key === 'm' ? period.month : period.year,
          today,
          onGo: (value) => {
            location.hash = dashboardHash(period.key === 'm' ? { key: 'm', month: value } : { key: 'y', year: value }, scope, view);
          },
        })
      : null;
  const periodNav = h('div', { class: 'period-nav', hidden: view === 'holdings' }, chips, stepper);
  const rangeText = h('p', { class: 'hint range-text' });
  const body = h('div', { class: 'dash-body' }, skeleton());
  attachSegmentSwipe(body, { keys: HOME_VIEW_KEYS, getValue: () => view, onChange: selectView });
  // 거래 내역으로 갈 때는 지금 보고 있는 기간과 집계 범위를 그대로 넘긴다.
  const listQuery = {
    from: range.from || undefined,
    to: range.to || undefined,
    status: scope === 'confirmed' ? 'confirmed' : undefined,
  };
  const listHash = tradesHash(listQuery);
  // 답을 기다리는 제보(F38)가 있으면 맨 위에 알림 카드(앱 제보 28·29). 홈을 기다리게 하지 않고 따로 채운다.
  const askSlot = h('div', { class: 'question-slot', hidden: true });
  loadQuestionIssues().then((state) => {
    const card = questionCard(state);
    if (!card || !askSlot.isConnected) return;
    askSlot.replaceChildren(card);
    askSlot.hidden = false;
  });
  container.replaceChildren(
    h(
      'section',
      { class: 'view dashboard' },
      // 로고·이름·제보·설정은 모든 탭에 공통인 상단 바(index.html)에 있다.
      h('h1', { class: 'visually-hidden' }, '홈'),
      askSlot,
      // 서버를 옮겼으면(계약 F37) '서버를 옮겼어요 · 변경 적용하기' 띠. 그 밖에는 숨긴 빈 자리.
      moveBand(),
      // 앱 안에서 새 APK가 있을 때만 채워진다(계약 F18). 그 밖에는 숨긴 빈 자리.
      updateBand(),
      // 처음 쓰는 사람에게 시작 안내(F26). 닫으면 다시 보이지 않는다. 빈 화면 안내는 그대로 둔다.
      welcomeCard(),
      viewNav,
      periodNav,
      rangeText,
      body,
      journalLink(),
    ),
  );

  const shared = {
    body,
    rangeText,
    range,
    scope,
    ctx,
    scopeHash: (nextScope) => dashboardHash(period, nextScope, view),
    allPeriodHash: dashboardHash('all', scope, view),
    period: period.key,
    emptyAll: () => emptyAll(null),
  };
  if (view === 'stats') {
    await renderStats(shared);
    return;
  }
  if (view === 'holdings') {
    await renderHoldings(shared);
    return;
  }

  let data;
  try {
    data = await getDashboard({ from: range.from, to: range.to, scope });
  } catch (err) {
    body.replaceChildren(
      h('p', { class: 'list-status', role: 'alert' }, `홈을 불러오지 못했습니다. ${err.message}`),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
    );
    return;
  }

  const t = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
  const r = data && data.range && typeof data.range === 'object' ? data.range : {};
  const firstDate = isValidYmd(r.first_date) ? r.first_date : null;
  const lastDate = isValidYmd(r.last_date) ? r.last_date : null;

  if (range.from) rangeText.textContent = `${range.from} ~ ${range.to}`;
  else if (firstDate && lastDate) rangeText.textContent = `전체 기간 ${firstDate} ~ ${lastDate}`;
  else rangeText.textContent = '';

  // 거래가 하나도 없다: 0을 늘어놓지 않는다.
  if (!firstDate && !(num(t.trades) > 0)) {
    periodNav.hidden = true;
    body.replaceChildren(emptyAll(data.assets, t, period));
    return;
  }

  const nodes = [];
  const unconfirmed = num(t.unconfirmed) || 0;
  // 확인 전·값이 다른 같은 날 거래 안내는 거래 내역 화면 한 곳에서 한다(0.24.4, 앱 제보 65). 홈은 확인된 것만 볼 때의 안내만.
  if (scope === 'confirmed') {
    nodes.push(
      notice(
        unconfirmed > 0 ? `확인된 거래만 보고 있습니다. 확인 전 ${groupDigits(unconfirmed)}건은 빠졌습니다.` : '확인된 거래만 보고 있습니다.',
        h('a', { class: 'btn btn-small', href: dashboardHash(period, 'all', view) }, '전체 보기'),
      ),
    );
  }

  if (!(num(t.trades) > 0)) {
    nodes.push(
      h(
        'div',
        { class: 'empty' },
        h('p', { class: 'empty-title' }, scope === 'confirmed' ? '이 기간에 확인된 거래가 없습니다.' : '이 기간에는 거래가 없습니다.'),
        period.key !== 'all' ? h('a', { class: 'btn', href: dashboardHash('all', scope) }, '전체 기간 보기') : null,
      ),
    );
    nodes.push(holdingCostCard(scope, dashboardHash(period, scope, 'holdings')), dividendRowCard(t, period));
    body.replaceChildren(...nodes.filter(Boolean));
    return;
  }

  nodes.unshift(summaryCard(t, listHash, period, scope), holdingCostCard(scope, dashboardHash(period, scope, 'holdings')));
  // 직접 입력한 거래만 있고 캡처는 한 장도 없으면 맨 위에 캡처 올리기를 둔다.
  const assets = data && data.assets && typeof data.assets === 'object' ? data.assets : null;
  if (assets && isNum(assets.total) && assets.total === 0) nodes.unshift(firstCaptureCard());

  const missing = missingNotes(t, listQuery, {
    amount: (n) => `금액 없는 거래 ${n}건은 매수·매도 금액 합계에서 빠졌습니다.`,
    pnl: (n) => `실현손익이 적히지 않은 매도 ${n}건은 실현손익 합계에서 빠졌습니다.`,
  });
  if (missing) nodes.push(missing);

  // 최근 거래: API의 recent(10건) 중 앞 5건만 보인다(계약 "최근 거래", 0.12.1 사용자 결정). 나머지는 '전체 보기'.
  const recent = Array.isArray(data.recent) ? data.recent.slice(0, RECENT_LIMIT) : [];
  if (recent.length) {
    nodes.push(
      section(
        '최근 거래',
        h(
          'ul',
          { class: 'trade-list' },
          recent.map((trade) =>
            tradeRow(trade, {
              onEdit: (tr) => openTradeDialog({ trade: tr, onSaved: () => ctx.reload(), onDeleted: () => ctx.reload() }),
            }),
          ),
        ),
        h('a', { class: 'btn btn-block', href: listHash }, num(t.trades) > recent.length ? `전체 보기 (${groupDigits(t.trades)}건)` : '전체 보기'),
      ),
    );
  }

  // 월별
  const byMonth = Array.isArray(data.by_month) ? data.by_month : [];
  if (byMonth.length) {
    nodes.push(
      section(
        '월별 매수·매도',
        monthChart(byMonth),
        h(
          'details',
          { class: 'table-details' },
          h('summary', { class: 'filters-summary' }, '월별 값을 표로 보기'),
          dataTable({
            caption: '월별 거래',
            columns: [{ label: '월', cell: (m) => formatMonth(m.month) }, { label: '거래', cls: 'num', cell: (m) => formatCount(num(m.trades)) }, ...moneyCols],
            rows: [...byMonth].reverse(),
          }),
        ),
      ),
    );
  }

  // 종목별
  const byInst = Array.isArray(data.by_instrument) ? data.by_instrument : [];
  if (byInst.length) {
    nodes.push(
      section(
        '종목별',
        limitedRows(byInst, (row) => instrumentRow(row, listQuery), '개'),
        byInst.some((row) => !row.name) ? h('p', { class: 'hint' }, '‘종목 없음’은 캡처에 종목명이 보이지 않는 거래입니다. 누르면 그 거래들을 봅니다.') : null,
      ),
    );
  }

  // 날짜별(최근 날짜부터)
  const byDate = Array.isArray(data.by_date) ? data.by_date.filter((d) => isValidYmd(d.date)) : [];
  if (byDate.length) nodes.push(section('날짜별', limitedRows([...byDate].reverse(), dateRow, '일')));

  const caps = capturesRow(data.assets);
  if (caps) nodes.push(caps);

  body.replaceChildren(...nodes);
}
