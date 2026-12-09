// 시장 일지 목록(#/journal, 계약 F39): 홈에서 들어오는 하위 화면이다.
// 순서(0.22.5, 앱 제보 41): F22와 같은 '최신순 ↓ / 오래된순 ↑' 한 단추. 주소 order=asc와 이 기기에 기억하고, 더 보기도 같은 순서로 잇는다.

// 월별 보기(0.23.0, 앱 제보 43): '목록 / 월별' 고르기. 월별은 한 번에 한 달(‹ 달 ›)을 받아 그 달의 건수와 월별 투자수익(제보 44)을 머리에 보인다(0.23.2, 제보 45: 손익 합계·마지막 누적 수익 줄은 뺐다).
// 0.23.8: 목록은 일지가 있는 해가 둘 이상이면 해 칩으로 한 해씩(제보 53, 주소 year=), 건수 글('일지 N건'·달 카드의 'N건')은 뺐다(제보 55).

import { h } from './dom.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { formatPnl, groupDigits, isNum } from './format.js';
import { formatMonth, monthOf, monthRange, todayYmd } from './dates.js';
import { currentMonth, pastMonth, periodStepper } from './period-step.js';
import { journalCard, openJournalDialog, PROFIT_LABEL } from './journal.js';
import { openMonthlyDialog } from './view-monthly.js';

const PAGE = 30;
const MONTH_LIMIT = 500;
const ORDERS = ['desc', 'asc'];
const ORDER_TEXT = { desc: '최신순', asc: '오래된순' };
const ORDER_KEY = 'moa-journal-order';
const VIEWS = ['list', 'month'];
const VIEW_TEXT = { list: '목록', month: '월별' };
const VIEW_KEY = 'moa-journal-view';
const UNSUPPORTED = '이 서버는 아직 시장 일지를 지원하지 않습니다. 서버를 0.22.0 이상으로 올리면 쓸 수 있습니다.';

/** 시장 일지 주소. 오래된순일 때만 order=asc, 월별일 때만 view=month(와 month), 목록에서 고른 해가 있으면 year를 싣는다. */
export function journalHash(order, view = 'list', month = null, year = null) {
  const q = new URLSearchParams();
  if (order === 'asc') q.set('order', 'asc');
  if (view === 'month') {
    q.set('view', 'month');
    if (month) q.set('month', month);
  } else if (year) {
    q.set('year', String(year));
  }
  const text = q.toString();
  return text ? `#/journal?${text}` : '#/journal';
}

/** 주소의 해(4자리 숫자)만 받는다. 아니면 null. */
export function askedJournalYear(value) {
  return /^\d{4}$/.test(String(value || '')) ? Number(value) : null;
}

/** 해 칩 차례: 최신순은 늦은 해부터, 오래된순은 이른 해부터. */
export function orderYears(years, order) {
  const list = [...new Set((Array.isArray(years) ? years : []).filter((y) => Number.isInteger(y)))].sort((a, b) => a - b);
  return order === 'asc' ? list : list.reverse();
}

/** 볼 순서: 주소에 적힌 값, 없으면 이 기기에 기억한 값, 그것도 없으면 최신순. */
export function journalOrder(asked, stored) {
  if (ORDERS.includes(asked)) return asked;
  return ORDERS.includes(stored) ? stored : 'desc';
}

/** 보기: 주소에 적힌 값, 없으면 이 기기에 기억한 값, 그것도 없으면 목록. */
export function journalView(asked, stored) {
  if (VIEWS.includes(asked)) return asked;
  return VIEWS.includes(stored) ? stored : 'list';
}

/** 한 달 일지 → {count, todaySum, lastTotal}. 합·마지막 값이 없으면 null. 받은 순서와 상관없이 가장 늦은 날짜의 누적 수익을 쓴다. */
export function monthSummary(items) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item.date === 'string');
  let todaySum = null;
  let lastTotal = null;
  let lastDate = '';
  for (const item of list) {
    if (isNum(item.today_profit)) todaySum = (todaySum || 0) + item.today_profit;
    if (isNum(item.total_profit) && item.date > lastDate) {
      lastDate = item.date;
      lastTotal = item.total_profit;
    }
  }
  return { count: list.length, todaySum, lastTotal };
}

function remembered(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장소를 못 써도 주소의 값으로 그대로 동작한다.
  }
}

function rememberOrder(value) {
  if (ORDERS.includes(value)) remember(ORDER_KEY, value);
}

function rememberView(value) {
  if (VIEWS.includes(value)) remember(VIEW_KEY, value);
}

export async function renderJournal(container, route, ctx) {
  const params = route && route.params ? route.params : new URLSearchParams();
  const asked = ORDERS.includes(params.get('order')) ? params.get('order') : null;
  const order = journalOrder(asked, remembered(ORDER_KEY));
  if (asked) rememberOrder(asked);
  const askedView = VIEWS.includes(params.get('view')) ? params.get('view') : null;
  const view = journalView(askedView, remembered(VIEW_KEY));
  if (askedView) rememberView(askedView);
  const today = todayYmd();
  const askedMonth = view === 'month' ? pastMonth(params.get('month'), today) : null;
  const askedYear = view === 'list' ? askedJournalYear(params.get('year')) : null;
  const nextOrder = order === 'asc' ? 'desc' : 'asc';
  const list = h('ul', { class: 'mj-list' });
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const yearRow = h('div', { class: 'chip-row mj-year-chips', role: 'group', 'aria-label': '해 고르기', hidden: true });
  const orderBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-small order-toggle',
      'aria-label': `순서: ${ORDER_TEXT[order]}. 누르면 ${ORDER_TEXT[nextOrder]}으로 바꿉니다.`,
      onclick: () => {
        // 최신순 주소에는 order가 없어 기억한 값으로 열리므로 먼저 기억한다.
        rememberOrder(nextOrder);
        ctx.replaceRoute(journalHash(nextOrder, view, askedMonth, askedYear));
        ctx.reload();
      },
    },
    ORDER_TEXT[order],
    h('span', { 'aria-hidden': 'true' }, order === 'asc' ? ' ↑' : ' ↓'),
  );
  const viewSwitch = h(
    'div',
    { class: 'segmented segmented-fill seg-2 mj-view-switch', role: 'group', 'aria-label': '시장 일지 보기' },
    VIEWS.map((key) =>
      h(
        'button',
        {
          type: 'button',
          class: 'seg-btn',
          'aria-pressed': key === view ? 'true' : 'false',
          onclick: () => {
            if (key === view) return;
            // 목록 주소에는 view가 없어 기억한 값으로 열리므로 먼저 기억한다.
            rememberView(key);
            ctx.replaceRoute(journalHash(order, key));
            ctx.reload();
          },
        },
        VIEW_TEXT[key],
      ),
    ),
  );
  const moreBtn = h('button', { type: 'button', class: 'btn btn-block', hidden: true }, '더 보기');
  const retryBtn = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => ctx.reload() }, '다시 시도');
  const reload = () => ctx.reload();
  const edit = (entry) => openJournalDialog({ entry, onSaved: reload, onDeleted: reload });
  const monthHead = h('div', { class: 'mj-month-head' });

  container.replaceChildren(
    h(
      'section',
      { class: 'view journal-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '시장 일지'),
      ),
      h(
        'section',
        { class: 'card mj-intro' },
        h('p', { class: 'hint' }, `코스피·코스닥 지수와 오늘·누적 수익(${PROFIT_LABEL})을 날짜마다 적어 둡니다. 실현손익과 따로 두는 참고 기록입니다.`),
        h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => openJournalDialog({ onSaved: reload, onDeleted: reload }) }, '시장 일지 기록'),
        h('a', { class: 'btn btn-block mj-monthly-link', href: '#/monthly' }, '월별 투자수익', h('span', { 'aria-hidden': 'true' }, ' ›')),
      ),
      viewSwitch,
      view === 'month' ? monthHead : null,
      h('div', { class: 'trades-list-head' }, orderBtn),
      view === 'list' ? yearRow : null,
      h('section', { class: 'card list-card' }, list, status, retryBtn, moreBtn),
    ),
  );
  if (ctx.setRefresher) ctx.setRefresher(null);

  function failed(err) {
    const unsupported = err.status === 404 || err.status === 405;
    status.textContent = unsupported ? UNSUPPORTED : `시장 일지를 불러오지 못했습니다. ${err.message}`;
    retryBtn.hidden = unsupported;
  }

  let items = [];
  let total = null;
  let range = {};

  async function page(offset) {
    status.textContent = '불러오는 중…';
    retryBtn.hidden = true;
    moreBtn.disabled = true;
    try {
      const res = await api.listJournal({ ...range, order, limit: PAGE, offset });
      const got = Array.isArray(res.items) ? res.items.filter((item) => item && typeof item.date === 'string') : [];
      items = items.concat(got);
      total = typeof res.total === 'number' ? res.total : items.length;
      list.append(...got.map((entry) => journalCard(entry, { onEdit: edit })));
      status.textContent = items.length ? '' : '아직 시장 일지가 없습니다. 위의 시장 일지 기록으로 첫 일지를 적어 보세요.';
      const remaining = Math.max(0, total - items.length);
      moreBtn.hidden = remaining <= 0 || !got.length;
      moreBtn.textContent = `더 보기 (남은 ${groupDigits(remaining)}건)`;
    } catch (err) {
      failed(err);
    } finally {
      moreBtn.disabled = false;
    }
  }

  /** 해 칩(0.23.8, 앱 제보 53): 일지가 있는 해가 둘 이상이면 한 해만(기본은 가장 늦은 해) 그해 범위로 읽는다. 해를 못 읽으면 칩 없이 전체. */
  async function pickListYear() {
    let years = [];
    try {
      years = await journalYears();
    } catch {
      return;
    }
    if (years.length < 2) return;
    const year = years.includes(askedYear) ? askedYear : Math.max(...years);
    range = { from: `${year}-01-01`, to: `${year}-12-31` };
    yearRow.replaceChildren(
      ...orderYears(years, order).map((y) =>
        h(
          'button',
          {
            type: 'button',
            class: 'chip-btn',
            'data-year': String(y),
            'aria-pressed': y === year ? 'true' : 'false',
            onclick: () => {
              if (y === year) return;
              ctx.replaceRoute(journalHash(order, 'list', null, y));
              ctx.reload();
            },
          },
          `${y}년`,
        ),
      ),
    );
    yearRow.hidden = false;
  }

  async function showMonth() {
    let month = askedMonth;
    try {
      if (!month) {
        // 주소에 달이 없으면 가장 최근 일지의 달(이번 달보다 뒤면 이번 달), 일지가 없으면 이번 달.
        const latest = await api.listJournal({ order: 'desc', limit: 1 });
        const first = latest && Array.isArray(latest.items) ? latest.items.find((item) => item && typeof item.date === 'string') : null;
        month = (first && pastMonth(monthOf(first.date), today)) || currentMonth(today);
      }
      const range = monthRange(month);
      const [res, record] = await Promise.all([
        api.listJournal({ from: range.from, to: range.to, order, limit: MONTH_LIMIT }),
        monthlyRecord(month),
      ]);
      const got = Array.isArray(res.items) ? res.items.filter((item) => item && typeof item.date === 'string') : [];
      const sum = monthSummary(got);
      const go = (target) => {
        ctx.replaceRoute(journalHash(order, 'month', target));
        ctx.reload();
      };
      monthHead.replaceChildren(periodStepper({ unit: 'month', value: month, today, onGo: go }), monthCard(month, record, reload));
      list.append(...got.map((entry) => journalCard(entry, { onEdit: edit })));
      status.textContent = sum.count ? '' : '이 달에는 시장 일지가 없습니다.';
    } catch (err) {
      failed(err);
    }
  }

  if (view === 'month') {
    await showMonth();
    return;
  }
  moreBtn.addEventListener('click', () => page(items.length));
  await pickListYear();
  await page(0);
}

/** 일지가 있는 해들(오름차순). 가장 이른·늦은 일지의 해 사이를 해마다 건수 1건만 물어 고른다. */
async function journalYears() {
  const [newest, oldest] = await Promise.all([api.listJournal({ order: 'desc', limit: 1 }), api.listJournal({ order: 'asc', limit: 1 })]);
  const yearOf = (res) => {
    const first = res && Array.isArray(res.items) ? res.items.find((item) => item && typeof item.date === 'string') : null;
    return first ? Number(first.date.slice(0, 4)) : null;
  };
  const hi = yearOf(newest);
  const lo = yearOf(oldest);
  if (!Number.isInteger(hi) || !Number.isInteger(lo)) return [];
  if (hi === lo) return [hi];
  const candidates = [];
  for (let y = lo; y <= hi && candidates.length < 100; y += 1) candidates.push(y);
  const totals = await Promise.all(candidates.map((y) => api.listJournal({ from: `${y}-01-01`, to: `${y}-12-31`, limit: 1 })));
  return candidates.filter((y, i) => totals[i] && totals[i].total > 0);
}

/** 그달 월별 투자수익(제보 44): 기록이면 그 기록, 없으면 null, 옛 서버·실패면 undefined(그 줄을 뺀다). */
async function monthlyRecord(month) {
  try {
    return await api.getMonthly(month);
  } catch (err) {
    if (err && err.status === 404 && err.message === '월별 투자수익 기록을 찾을 수 없습니다.') return null;
    return undefined;
  }
}

function summaryRow(label, value) {
  return h('div', { class: 'mj-month-row' }, h('dt', null, label), h('dd', null, value));
}

function pnlText(n) {
  const pnl = formatPnl(n);
  return h('span', { class: `num ${pnl.cls}` }, pnl.text);
}

function monthCard(month, record, reload) {
  // 0.23.2(앱 제보 45): 손익 합계·마지막 누적 수익 줄은 빼고, 제목과 월별 투자수익 줄만 둔다. 0.23.8(제보 55): 제목은 달만(건수 없음).
  const rows = [];
  if (record !== undefined) {
    const open = () => openMonthlyDialog({ month, record: record || null, onSaved: reload, onDeleted: reload });
    const button = record
      ? h(
          'button',
          { type: 'button', class: 'btn btn-small mj-month-record', 'aria-label': `월별 투자수익 ${formatPnl(record.amount).text}, 고치기`, onclick: open },
          pnlText(record.amount),
        )
      : h('button', { type: 'button', class: 'btn btn-small mj-month-record', onclick: open }, '기록하기');
    rows.push(summaryRow('월별 투자수익', button));
  }
  return h(
    'section',
    { class: 'card mj-month-card', 'aria-label': `${formatMonth(month)} 요약` },
    h('h2', { class: 'section-title' }, formatMonth(month)),
    rows.length ? h('dl', { class: 'mj-month-sum' }, rows) : null,
  );
}
