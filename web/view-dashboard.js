// 대시보드(첫 화면): 기간별 거래 요약, 확인 전·빠진 값 안내, 월별 막대, 종목별 표, 날짜별 목록, 최근 거래.
// 계약: docs/api-contract.md "거래와 대시보드". 합계는 서버가 낸 값을 그대로 쓰고, null은 '—'로 보인다(0으로 바꾸지 않는다).

import { h } from './dom.js';
import { getDashboard } from './state.js';
import { NONE, formatCount, formatWon, groupDigits, isNum } from './format.js';
import { PERIODS, addMonths, formatDateWeekday, formatMonth, isValidYmd, parseMonth, periodRange, todayYmd } from './dates.js';
import { openTradeDialog, pnlNode, tradeRow } from './trades.js';
import { instrumentHash } from './view-instruments.js';
import { tradesHash } from './view-trades.js';

const PERIOD_KEYS = PERIODS.map(([key]) => key);
const LIST_LIMIT = 10;
const CHART_MONTHS = 24;

function dashboardHash(period, scope) {
  const q = new URLSearchParams();
  if (period !== 'all') q.set('period', period);
  if (scope === 'confirmed') q.set('scope', 'confirmed');
  const s = q.toString();
  return s ? `#/dashboard?${s}` : '#/dashboard';
}

function num(n) {
  return isNum(n) ? n : null;
}

// ---------- 표 ----------

/**
 * 좁은 화면에서는 행마다 카드처럼 '항목 값' 줄로 쌓이고, 넓은 화면에서는 보통 표로 보인다.
 * columns: [{label, cell(row) → node|string, cls}]. 첫 열은 행 제목(th).
 */
function dataTable({ caption, columns, rows }) {
  return h(
    'table',
    { class: 'rtable' },
    h('caption', { class: 'visually-hidden' }, caption),
    h('thead', null, h('tr', null, columns.map((c) => h('th', { scope: 'col', class: c.cls }, c.label)))),
    h(
      'tbody',
      null,
      rows.map((row) =>
        h(
          'tr',
          null,
          columns.map((c, i) =>
            i === 0
              ? h('th', { scope: 'row', class: c.cls }, c.cell(row))
              : h('td', { class: c.cls, 'data-label': c.label }, c.cell(row)),
          ),
        ),
      ),
    ),
  );
}

/** 처음 LIST_LIMIT줄만 보이고 '모두 보기'로 펼친다. */
function limitedTable(opts, unit) {
  const { rows } = opts;
  const box = h('div', { class: 'table-box' });
  const render = (all) => {
    const shown = all ? rows : rows.slice(0, LIST_LIMIT);
    const nodes = [dataTable({ ...opts, rows: shown })];
    if (!all && rows.length > LIST_LIMIT) {
      nodes.push(
        h('button', { type: 'button', class: 'btn btn-block', onclick: () => render(true) }, `모두 보기 (${rows.length}${unit})`),
      );
    }
    box.replaceChildren(...nodes);
  };
  render(false);
  return box;
}

const moneyCols = [
  { label: '매수', cls: 'num', cell: (r) => formatWon(num(r.buy_amount)) },
  { label: '매도', cls: 'num', cell: (r) => formatWon(num(r.sell_amount)) },
  { label: '실현손익', cls: 'num', cell: (r) => pnlNode(num(r.realized_pnl)) },
];

// ---------- 월별 막대 ----------

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, String(value));
  for (const child of children) {
    if (child === null || child === undefined) continue;
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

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

function notice(text, action) {
  return h('div', { class: 'notice notice-row' }, h('p', null, text), action || null);
}

function summaryCard(t, listHash) {
  const buyCount = num(t.buy_count);
  const sellCount = num(t.sell_count);
  let pnlHint;
  if (isNum(t.realized_pnl)) pnlHint = '매도 거래에 적힌 실현손익을 더한 값입니다.';
  else if (sellCount === 0) pnlHint = '이 기간에는 매도 거래가 없습니다.';
  else pnlHint = '매도 거래에 실현손익이 적혀 있지 않습니다.';

  const tradeText = [formatCount(num(t.trades))];
  if (buyCount !== null || sellCount !== null) {
    tradeText.push(`매수 ${isNum(buyCount) ? groupDigits(buyCount) : NONE} · 매도 ${isNum(sellCount) ? groupDigits(sellCount) : NONE}`);
  }
  const row = (label, value) => h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', { class: 'num' }, value));
  // 거래 수를 누르면 같은 기간의 거래 내역으로 간다.
  const tradeValue =
    num(t.trades) > 0
      ? h('a', { class: 'sum-link', href: listHash }, tradeText.join(' · '), h('span', { 'aria-hidden': 'true' }, ' ›'))
      : tradeText.join(' · ');

  return h(
    'section',
    { class: 'card summary', 'aria-label': '요약' },
    h('p', { class: 'summary-label' }, '실현손익'),
    h('p', { class: 'summary-hero' }, pnlNode(num(t.realized_pnl))),
    h('p', { class: 'hint' }, pnlHint),
    h(
      'dl',
      { class: 'sum-rows' },
      row('매수 금액', formatWon(num(t.buy_amount))),
      row('매도 금액', formatWon(num(t.sell_amount))),
      row('거래', tradeValue),
      row('종목', formatCount(num(t.instruments), '개')),
    ),
  );
}

function section(title, ...children) {
  return h('section', { class: 'card dash-section' }, h('h2', { class: 'section-title' }, title), ...children);
}

function assetsLine(assets) {
  if (!assets || typeof assets !== 'object') return null;
  const parts = [];
  if (isNum(assets.total)) parts.push(`사진 ${groupDigits(assets.total)}장`);
  if (isNum(assets.undated) && assets.undated > 0) parts.push(`날짜 없음 ${groupDigits(assets.undated)}`);
  if (isNum(assets.needs_review) && assets.needs_review > 0) parts.push(`확인 필요 ${groupDigits(assets.needs_review)}`);
  if (isNum(assets.analysis_pending) && assets.analysis_pending > 0) parts.push(`인식 대기 ${groupDigits(assets.analysis_pending)}`);
  if (!parts.length) return null;
  return h('a', { class: 'row-link assets-line', href: '#/inbox' }, h('span', { class: 'row-title' }, '근거 사진'), h('span', { class: 'row-sub' }, parts.join(' · ')));
}

function emptyAll(ctx, assets) {
  return h(
    'div',
    { class: 'empty dash-empty' },
    h('p', { class: 'empty-title' }, '아직 거래 기록이 없습니다.'),
    h('p', null, '체결 내역 캡처를 올리면 자동 인식으로 거래가 만들어집니다. 직접 입력할 수도 있습니다.'),
    h(
      'div',
      { class: 'empty-actions' },
      h('a', { class: 'btn btn-primary', href: '#/upload' }, '캡처 올리기'),
      h('button', { type: 'button', class: 'btn', onclick: () => openTradeDialog({ onSaved: () => ctx.reload() }) }, '거래 직접 입력'),
    ),
    assetsLine(assets),
  );
}

// ---------- 화면 ----------

export async function renderDashboard(container, route, ctx) {
  const params = route.params;
  const period = PERIOD_KEYS.includes(params.get('period')) ? params.get('period') : 'all';
  const scope = params.get('scope') === 'confirmed' ? 'confirmed' : 'all';
  const range = periodRange(period, todayYmd());

  const periodNav = h(
    'nav',
    { class: 'segmented segmented-fill', 'aria-label': '기간' },
    PERIODS.map(([key, label]) =>
      h('a', { class: 'seg-btn', href: dashboardHash(key, scope), 'aria-current': key === period ? 'true' : null }, label),
    ),
  );
  const rangeText = h('p', { class: 'hint range-text' });
  const body = h('div', { class: 'dash-body' }, h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));
  const addBtn = h(
    'button',
    { type: 'button', class: 'btn', onclick: () => openTradeDialog({ onSaved: () => ctx.reload() }) },
    '거래 입력',
  );
  // 거래 내역으로 갈 때는 지금 보고 있는 기간과 집계 범위를 그대로 넘긴다.
  const listQuery = {
    from: range.from || undefined,
    to: range.to || undefined,
    status: scope === 'confirmed' ? 'confirmed' : undefined,
  };
  const listHash = tradesHash(listQuery);
  const listLink = h('a', { class: 'btn', href: tradesHash({}) }, '거래 내역');
  container.replaceChildren(
    h(
      'section',
      { class: 'view dashboard' },
      h('div', { class: 'view-head' }, h('h1', { class: 'view-title' }, '대시보드'), h('div', { class: 'head-actions' }, listLink, addBtn)),
      periodNav,
      rangeText,
      body,
    ),
  );

  let data;
  try {
    data = await getDashboard({ from: range.from, to: range.to, scope });
  } catch (err) {
    body.replaceChildren(
      h('p', { class: 'list-status', role: 'alert' }, `대시보드를 불러오지 못했습니다. ${err.message}`),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
    );
    return;
  }

  const t = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
  const r = data && data.range && typeof data.range === 'object' ? data.range : {};
  const firstDate = isValidYmd(r.first_date) ? r.first_date : null;
  const lastDate = isValidYmd(r.last_date) ? r.last_date : null;

  if (range.from) rangeText.textContent = `${range.from} ~ ${range.to}`;
  else if (firstDate && lastDate) rangeText.textContent = `전체 기간: ${firstDate} ~ ${lastDate}`;
  else rangeText.textContent = '';

  // 거래가 하나도 없다: 0을 늘어놓지 않는다.
  if (!firstDate && !(num(t.trades) > 0)) {
    periodNav.hidden = true;
    addBtn.hidden = true;
    listLink.hidden = true;
    body.replaceChildren(emptyAll(ctx, data.assets));
    return;
  }

  const nodes = [];
  const unconfirmed = num(t.unconfirmed) || 0;
  if (scope === 'confirmed') {
    nodes.push(
      notice(
        unconfirmed > 0 ? `확인된 거래만 보고 있습니다. 확인 전 ${groupDigits(unconfirmed)}건은 빠졌습니다.` : '확인된 거래만 보고 있습니다.',
        h('a', { class: 'btn btn-small', href: dashboardHash(period, 'all') }, '전체 보기'),
      ),
    );
  } else if (unconfirmed > 0) {
    nodes.push(
      notice(
        `자동 인식 등 확인 전 거래 ${groupDigits(unconfirmed)}건이 합계에 들어 있습니다.`,
        h('a', { class: 'btn btn-small', href: dashboardHash(period, 'confirmed') }, '확인된 것만 보기'),
      ),
    );
  }

  if (!(num(t.trades) > 0)) {
    nodes.push(
      h(
        'div',
        { class: 'empty' },
        h('p', null, scope === 'confirmed' ? '이 기간에 확인된 거래가 없습니다.' : '이 기간에는 거래가 없습니다.'),
        period !== 'all' ? h('a', { class: 'btn', href: dashboardHash('all', scope) }, '전체 기간 보기') : null,
      ),
    );
    body.replaceChildren(...nodes);
    return;
  }

  const missing = [];
  if (num(t.missing_amount) > 0) missing.push(`금액 없는 거래 ${groupDigits(t.missing_amount)}건은 매수·매도 금액 합계에서 빠졌습니다.`);
  if (num(t.missing_pnl) > 0) missing.push(`실현손익이 적히지 않은 매도 ${groupDigits(t.missing_pnl)}건은 실현손익 합계에서 빠졌습니다.`);
  if (missing.length) nodes.push(h('div', { class: 'notice notice-soft' }, missing.map((m) => h('p', null, m))));

  nodes.push(summaryCard(t, listHash));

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
            columns: [
              { label: '월', cell: (m) => formatMonth(m.month) },
              { label: '거래', cls: 'num', cell: (m) => formatCount(num(m.trades)) },
              ...moneyCols,
            ],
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
        limitedTable(
          {
            caption: '종목별 거래',
            columns: [
              {
                label: '종목',
                cell: (row) =>
                  row.name
                    ? h('a', { class: 'cell-link', href: instrumentHash(row.name) }, row.name)
                    : h('a', { class: 'cell-link is-missing', href: tradesHash({ ...listQuery, no_instrument: true }) }, '종목 없음'),
              },
              ...moneyCols,
            ],
            rows: byInst,
          },
          '개',
        ),
        byInst.some((row) => !row.name) ? h('p', { class: 'hint' }, '‘종목 없음’은 캡처에 종목명이 보이지 않는 거래입니다.') : null,
      ),
    );
  }

  // 날짜별(최근 날짜부터)
  const byDate = Array.isArray(data.by_date) ? data.by_date.filter((d) => isValidYmd(d.date)) : [];
  if (byDate.length) {
    nodes.push(
      section(
        '날짜별',
        limitedTable(
          {
            caption: '날짜별 거래',
            columns: [
              {
                label: '날짜',
                cell: (d) => h('a', { class: 'cell-link', href: `#/dates?date=${d.date}` }, formatDateWeekday(d.date)),
              },
              { label: '거래', cls: 'num', cell: (d) => formatCount(num(d.trades)) },
              ...moneyCols,
            ],
            rows: [...byDate].reverse(),
          },
          '일',
        ),
      ),
    );
  }

  // 최근 거래
  const recent = Array.isArray(data.recent) ? data.recent : [];
  if (recent.length) {
    nodes.push(
      section(
        '최근 거래',
        h(
          'ul',
          { class: 'trade-list' },
          recent.map((trade) =>
            tradeRow(trade, {
              thumb: true,
              onEdit: (tr) => openTradeDialog({ trade: tr, onSaved: () => ctx.reload(), onDeleted: () => ctx.reload() }),
            }),
          ),
        ),
        h(
          'a',
          { class: 'btn btn-block', href: listHash },
          num(t.trades) > recent.length ? `전체 보기 (${groupDigits(t.trades)}건)` : '전체 보기',
        ),
      ),
    );
  }

  const assets = assetsLine(data.assets);
  if (assets) nodes.push(assets);

  body.replaceChildren(...nodes);
}
