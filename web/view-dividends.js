// 배당금 목록(#/dividends, 계약 F24): 합계·건수, 기간(전체/올해/지난해), 순서 단추(F22와 같은 모양), 더 보기.
// 주소: #/dividends?period=year|lastyear&order=asc. 순서는 이 기기에 따로 기억한다(거래 내역 순서와 섞지 않는다).
// 배당금 API가 없는 옛 서버면 안내만 보인다. 금액은 손익이 아니므로 빨강·파랑을 쓰지 않는다.

import { h } from './dom.js';
import { formatWon, groupDigits, isNum } from './format.js';
import { todayYmd } from './dates.js';
import { icon } from './icons.js';
import { DIVIDENDS_UNSUPPORTED, dividendPager, isDividendsUnsupported, openDividendDialog } from './dividends.js';

const PERIOD_OPTIONS = [
  ['', '전체'],
  ['year', '올해'],
  ['lastyear', '지난해'],
];
const ORDERS = ['desc', 'asc'];
const ORDER_TEXT = { desc: '최신순', asc: '오래된순' };
const ORDER_KEY = 'moa-dividends-order';

function rememberedOrder() {
  try {
    const value = localStorage.getItem(ORDER_KEY);
    return ORDERS.includes(value) ? value : null;
  } catch {
    return null;
  }
}

function rememberOrder(value) {
  if (!ORDERS.includes(value)) return;
  try {
    localStorage.setItem(ORDER_KEY, value);
  } catch {
    // 저장소를 못 써도 주소의 순서로 그대로 동작한다.
  }
}

/** 배당금 목록 주소. 오래된순일 때만 order를 싣는다. */
export function dividendsHash({ period, order } = {}) {
  const p = new URLSearchParams();
  if (period === 'year' || period === 'lastyear') p.set('period', period);
  if (order === 'asc') p.set('order', 'asc');
  const s = p.toString();
  return s ? `#/dividends?${s}` : '#/dividends';
}

function periodRangeOf(period, today) {
  const year = Number(today.slice(0, 4));
  if (period === 'year') return { from: `${year}-01-01`, to: `${year}-12-31` };
  if (period === 'lastyear') return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
  return {};
}

export async function renderDividends(container, route, ctx) {
  const params = route.params;
  const period = PERIOD_OPTIONS.some(([key]) => key && key === params.get('period')) ? params.get('period') : '';
  const askedOrder = ORDERS.includes(params.get('order')) ? params.get('order') : null;
  const order = askedOrder || rememberedOrder() || 'desc';
  if (askedOrder) rememberOrder(askedOrder);
  else if (order !== 'desc' && ctx.replaceRoute) ctx.replaceRoute(dividendsHash({ period, order }));

  function apply(next) {
    ctx.replaceRoute(dividendsHash(next));
    ctx.reload();
  }

  const range = periodRangeOf(period, todayYmd());
  const periodLabel = PERIOD_OPTIONS.find(([key]) => key === period)[1];

  // ----- 합계 -----
  const heroAmount = h('p', { class: 'summary-hero num' }, '…');
  const heroCount = h('p', { class: 'hint', role: 'status' });
  const summary = h(
    'section',
    { class: 'card summary dividend-summary', 'aria-label': '배당금 합계' },
    h('p', { class: 'summary-label' }, `받은 배당금 · ${periodLabel}`),
    heroAmount,
    heroCount,
  );

  const periodNav = h(
    'div',
    { class: 'segmented segmented-fill seg-3', role: 'group', 'aria-label': '기간' },
    PERIOD_OPTIONS.map(([key, label]) =>
      h(
        'button',
        { type: 'button', class: 'seg-btn', 'aria-pressed': String(key === period), onclick: () => apply({ period: key, order }) },
        label,
      ),
    ),
  );

  const nextOrder = order === 'asc' ? 'desc' : 'asc';
  const orderBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-small order-toggle',
      'aria-label': `순서: ${ORDER_TEXT[order]}. 누르면 ${ORDER_TEXT[nextOrder]}으로 바꿉니다.`,
      onclick: () => {
        rememberOrder(nextOrder);
        apply({ period, order: nextOrder });
      },
    },
    ORDER_TEXT[order],
    h('span', { 'aria-hidden': 'true' }, order === 'asc' ? ' ↑' : ' ↓'),
  );
  const countText = h('p', { class: 'trades-count' });
  const listHead = h('div', { class: 'trades-list-head' }, countText, orderBtn);

  const unsupported = h('p', { class: 'notice', role: 'status', hidden: true }, DIVIDENDS_UNSUPPORTED);
  const listCard = h('section', { class: 'card list-card' });

  let pager = null;
  const addBtn = h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => addDividend() }, '배당금 입력');
  function addDividend() {
    openDividendDialog({ onSaved: () => pager && pager.refresh() });
  }

  pager = dividendPager({
    query: { ...range, order: order === 'asc' ? 'asc' : undefined },
    pageSize: 100,
    groupByDate: true,
    renderEmpty: () =>
      h(
        'div',
        { class: 'empty' },
        h('p', { class: 'empty-title' }, period ? `${periodLabel} 받은 배당금 기록이 없습니다.` : '받은 배당금을 기록해 보세요'),
        h('div', { class: 'empty-actions' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: addDividend }, '배당금 입력')),
      ),
    onFirst: (res) => {
      const total = typeof res.total === 'number' ? res.total : null;
      heroAmount.textContent = isNum(res.total_amount) ? formatWon(res.total_amount) : formatWon(null);
      heroCount.textContent = total === null ? '' : `${groupDigits(total)}건`;
      countText.textContent = total === null ? '' : `배당금 ${groupDigits(total)}건`;
    },
    onError: (err) => {
      if (!isDividendsUnsupported(err)) {
        heroAmount.textContent = formatWon(null);
        return false;
      }
      unsupported.hidden = false;
      summary.hidden = true;
      periodNav.hidden = true;
      listHead.hidden = true;
      listCard.hidden = true;
      addBtn.disabled = true;
      return true;
    },
  });
  listCard.append(pager.el);

  container.replaceChildren(
    h(
      'section',
      { class: 'view dividends-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '배당금'),
        h('div', { class: 'head-actions' }, addBtn),
      ),
      unsupported,
      summary,
      periodNav,
      h('p', { class: 'hint' }, '배당금은 실현손익·매수·매도 합계에 더하지 않습니다.'),
      listHead,
      listCard,
    ),
  );
  if (ctx.setRefresher) ctx.setRefresher(() => pager.refresh());
  await pager.load();
}
