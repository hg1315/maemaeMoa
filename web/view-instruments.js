// 종목별: 종목 목록(이름 검색, 최근 거래순/처음 거래순)과 한 종목의 거래·배당금·사진.
// 목록 순서(F25): '최근 거래순 / 처음 거래순' 한 단추. 처음 거래순은 주소(sort=first)와 이 기기에 기억한다. 지도 보기는 그대로.
// 목록에는 사진에 연결된 종목과 거래에만 있는 종목을 함께 보여 준다(같은 종목 판정은 대소문자·공백 무시).

import { h } from './dom.js';
import { getDashboard, getInstrumentMap, getInstruments } from './state.js';
import { captureGrid } from './grid.js';
import { icon } from './icons.js';
import { reportButton } from './issues.js';
import { foldName, formatCount, formatWon, groupDigits, isNum } from './format.js';
import { formatDateWeekday, isValidYmd } from './dates.js';
import { pnlNode, tradePager } from './trades.js';
import { ORDER_TEXT, rememberOrder, rememberedOrder, tradesHash } from './view-trades.js';
import { dividendPager, dividendTotalsByName, incomeNode, isDividendsUnsupported } from './dividends.js';
import { dividendsHash } from './view-dividends.js';
import {
  CATEGORIES,
  categoryOf,
  categorySwitch,
  instrumentsHash,
  preferredView,
  rememberMapSettings,
  rememberedMapSettings,
  renderMap,
  resolveCategory,
  splitByCategory,
  viewSwitch,
} from './view-map.js';

const CATEGORY_UNSUPPORTED_LIST = '이 서버는 개별주·ETF 구분을 아직 알려 주지 않아 전체 종목을 보여 줍니다.';
const SORT_UNSUPPORTED = '이 서버는 처음 거래한 날을 아직 알려 주지 않아 최근 거래순으로 보여 줍니다.';
const SORT_TEXT = { recent: '최근 거래순', first: '처음 거래순' };
const SORT_KEY = 'moa-instruments-sort';

function rememberedSort() {
  try {
    const value = localStorage.getItem(SORT_KEY);
    return value === 'first' || value === 'recent' ? value : null;
  } catch {
    return null;
  }
}

function rememberSort(value) {
  try {
    localStorage.setItem(SORT_KEY, value);
  } catch {
    // 저장소를 못 써도 주소의 순서로 그대로 동작한다.
  }
}

/** 종목 목록 주소. 처음 거래순일 때만 sort=first를 싣는다(최근 거래순은 싣지 않는다). */
function listHash(category, sort) {
  return instrumentsHash({ view: 'list', category }) + (sort === 'first' ? '&sort=first' : '');
}

const label = (key) => (CATEGORIES.find(([k]) => k === key) || [key, key])[1];

export function instrumentHash(name) {
  return `#/instruments/${encodeURIComponent(name)}`;
}

function num(n) {
  return isNum(n) ? n : null;
}

export async function renderInstruments(container, route, ctx) {
  if (route.args.length > 0 && route.args[0]) {
    await renderOne(container, route.args[0]);
    return;
  }
  // `지도 / 목록`(종목 지도). 주소 값이 있으면 그것을 쓰고 이 기기에 기억한다(설정 기억).
  // 없으면 기억한 값, 그것도 없으면 지도에 오를 종목이 둘 이상일 때 지도가 기본이다.
  const asked = route.params.get('view');
  let view;
  if (asked === 'map' || asked === 'list') {
    view = asked;
    rememberMapSettings({ view });
  } else {
    view = rememberedMapSettings().view || (await preferredView());
  }
  if (view === 'map') await renderMap(container, route);
  else await renderList(container, route, ctx);
}

/**
 * 사진 종목과 거래 종목을 합친다.
 * 정렬 recent: 최근 날짜 내림차순(없으면 맨 뒤), 그다음 이름.
 * 정렬 first(F25): 처음 거래한 날(first_date) 오름차순, 거래 없이 사진만 있는 종목은 그 뒤에 사진 날짜 오름차순, 날짜가 없으면 맨 뒤, 같으면 이름.
 * 구분(F23)은 서버가 준 값만 쓴다: 사진 종목(/api/instruments)과 지도 종목(/api/instruments/map)의 category.
 * 거래에만 있는 종목은 대시보드 응답에 구분이 없어 지도 종목에서 찾고, 어디에도 없으면 null(지어내지 않는다).
 */
function mergeInstruments(photoItems, tradeRows, mapItems = [], sort = 'recent') {
  const map = new Map();
  const cats = new Map();
  for (const item of [...mapItems, ...photoItems]) {
    if (item && typeof item.name === 'string' && categoryOf(item)) cats.set(foldName(item.name), categoryOf(item));
  }
  for (const item of photoItems) {
    if (!item || typeof item.name !== 'string') continue;
    map.set(foldName(item.name), {
      name: item.name,
      photos: num(item.count),
      trades: null,
      latest: isValidYmd(item.latest_date) ? item.latest_date : null,
      photoDate: isValidYmd(item.latest_date) ? item.latest_date : null,
      first: null,
    });
  }
  for (const row of tradeRows) {
    if (!row || typeof row.name !== 'string' || !row.name) continue;
    const key = foldName(row.name);
    const entry = map.get(key) || { name: row.name, photos: null, trades: null, latest: null, photoDate: null, first: null };
    entry.trades = num(row.trades);
    if (isValidYmd(row.last_date) && (!entry.latest || row.last_date > entry.latest)) entry.latest = row.last_date;
    if (isValidYmd(row.first_date)) entry.first = row.first_date;
    map.set(key, entry);
  }
  for (const [key, entry] of map) entry.category = cats.get(key) || null;
  const byName = (a, b) => a.name.localeCompare(b.name, 'ko');
  if (sort === 'first') {
    // 0: 거래가 있는 종목(처음 거래한 날), 1: 사진만 있는 종목(사진 날짜), 2: 날짜 없음.
    const rank = (e) => (e.first ? 0 : e.photoDate ? 1 : 2);
    const dateOf = (e) => e.first || e.photoDate || '';
    return [...map.values()].sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (dateOf(a) !== dateOf(b)) return dateOf(a) < dateOf(b) ? -1 : 1;
      return byName(a, b);
    });
  }
  return [...map.values()].sort((a, b) => {
    if (a.latest !== b.latest) {
      if (!a.latest) return 1;
      if (!b.latest) return -1;
      return a.latest < b.latest ? 1 : -1;
    }
    return byName(a, b);
  });
}

async function renderList(container, route, ctx) {
  // 구분(F23): 주소 → 기억 → 전체. 목록은 한 번 받은 종목을 화면에서 거르고, 전체는 개별주·ETF 두 묶음으로 나눈다.
  const category = resolveCategory(route.params);
  // 순서(F25): 주소 → 기억 → 최근 거래순. 주소 값은 기억하고, 기억으로 처음 거래순을 열었으면 주소에도 싣는다.
  const askedSort = route.params.get('sort') === 'first' ? 'first' : null;
  const sort = askedSort || rememberedSort() || 'recent';
  if (askedSort) rememberSort(askedSort);
  else if (sort === 'first' && ctx && ctx.replaceRoute) ctx.replaceRoute(listHash(category, sort));
  const nextSort = sort === 'first' ? 'recent' : 'first';
  const sortBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-small order-toggle',
      'aria-label': `순서: ${SORT_TEXT[sort]}. 누르면 ${SORT_TEXT[nextSort]}으로 바꿉니다.`,
      onclick: () => {
        // 최근 거래순은 주소에 싣지 않으므로 먼저 기억해 둔다.
        rememberSort(nextSort);
        if (ctx && ctx.replaceRoute) {
          ctx.replaceRoute(listHash(category, nextSort));
          ctx.reload();
        } else {
          location.hash = listHash(category, nextSort);
        }
      },
    },
    SORT_TEXT[sort],
    h('span', { 'aria-hidden': 'true' }, sort === 'first' ? ' ↑' : ' ↓'),
  );
  const sortHint = h('p', { class: 'hint' }, SORT_TEXT[sort]);
  const search = h('input', {
    type: 'search',
    class: 'input',
    id: 'instrument-filter',
    placeholder: '종목 이름 검색',
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'search',
  });
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const notice = h('p', { class: 'notice notice-soft', hidden: true });
  const listCard = h('section', { class: 'card list-card' });
  const root = h(
    'section',
    { class: 'view' },
    h('header', { class: 'view-head' }, h('h1', { class: 'view-title' }, '종목'), sortHint),
    viewSwitch('list'),
    categorySwitch(category, (key) => listHash(key, sort)),
    h('label', { class: 'search-box', for: 'instrument-filter' }, icon('search', { size: 20 }), h('span', { class: 'visually-hidden' }, '종목 이름 검색'), search),
    h('div', { class: 'trades-list-head inst-list-head' }, sortBtn),
    notice,
    status,
    listCard,
  );
  container.replaceChildren(root);

  let photoItems;
  let tradeRows = [];
  let mapItems = [];
  try {
    const [photos, dash, imap] = await Promise.all([
      getInstruments(),
      getDashboard({}).catch(() => null),
      // 거래에만 있는 종목의 구분을 찾는다(전체 기간·전체 구분, 종목 수로 보기를 정할 때와 같은 조회라 대개 이미 받아 둠).
      getInstrumentMap({}).catch(() => null),
    ]);
    photoItems = photos;
    if (dash && Array.isArray(dash.by_instrument)) tradeRows = dash.by_instrument;
    if (imap && Array.isArray(imap.items)) mapItems = imap.items;
  } catch (err) {
    status.textContent = err.message;
    return;
  }
  // 처음 거래한 날을 주지 않는 옛 서버: 거래 종목을 처음 거래순으로 놓을 수 없으니 최근 거래순으로 보이고 알린다.
  const firstKnown = !tradeRows.length || tradeRows.some((row) => row && typeof row === 'object' && 'first_date' in row);
  const effectiveSort = sort === 'first' && !firstKnown ? 'recent' : sort;
  const notes = [];
  if (sort === 'first' && !firstKnown) {
    notes.push(SORT_UNSUPPORTED);
    sortHint.textContent = SORT_TEXT.recent;
  }
  const all = mergeInstruments(photoItems, tradeRows, mapItems, effectiveSort);

  if (!all.length) {
    status.textContent = '';
    listCard.replaceWith(
      h('p', { class: 'empty' }, '아직 종목이 없습니다. 사진에 종목을 넣거나 거래를 입력하면 여기에 모입니다.'),
    );
    search.disabled = true;
    return;
  }

  // 구분이 하나도 없는 옛 서버 응답: 거를 수 없으니 전체를 한 목록으로 두고 알린다(묶음도 만들지 않는다).
  const known = all.some((item) => item.category);
  if (category !== 'all' && !known) notes.push(CATEGORY_UNSUPPORTED_LIST);
  if (notes.length) {
    notice.textContent = notes.join(' ');
    notice.hidden = false;
  }
  const items = category === 'all' || !known ? all : all.filter((item) => item.category === category);
  if (!items.length) {
    status.textContent = '';
    listCard.replaceWith(h('p', { class: 'empty' }, `${label(category)} 종목이 없습니다.`));
    search.disabled = true;
    return;
  }

  const rows = items.map((item) => {
    const meta = [];
    if (item.trades !== null) meta.push(`거래 ${groupDigits(item.trades)}건`);
    if (item.photos !== null) meta.push(`사진 ${groupDigits(item.photos)}장`);
    if (effectiveSort === 'first') {
      if (item.first) meta.push(`처음 ${formatDateWeekday(item.first)}`);
      else if (item.photoDate) meta.push(`사진 ${formatDateWeekday(item.photoDate)}`);
      else meta.push('날짜 없음');
    } else {
      meta.push(item.latest ? `최근 ${formatDateWeekday(item.latest)}` : '날짜 없음');
    }
    const el = h(
      'li',
      null,
      h(
        'a',
        { class: 'row-link has-avatar', href: instrumentHash(item.name) },
        h('span', { class: 'row-avatar instrument-avatar', 'aria-hidden': 'true' }, [...item.name][0]),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, item.name), h('span', { class: 'row-sub' }, meta.join(' · '))),
        h('span', { class: 'row-chevron', 'aria-hidden': 'true' }, icon('chevron', { size: 20 })),
      ),
    );
    return { el, key: foldName(item.name), category: item.category };
  });

  // 전체 보기는 개별주·ETF 묶음(머리글과 종목 수), 거른 보기·옛 서버는 한 목록.
  const groups = category === 'all' ? splitByCategory(rows, (row) => row.category) : null;
  const sections = (groups || [{ key: 'one', name: null, items: rows }]).map((group) => {
    const count = h('span', { class: 'group-count' });
    const list = h('ul', { class: 'row-list' }, group.items.map((row) => row.el));
    const el = group.name
      ? h('section', { class: 'group inst-group' }, h('h2', { class: 'group-title' }, `${group.name} `, count), list)
      : list;
    return { el, count, rows: group.items };
  });
  listCard.replaceChildren(...sections.map((section) => section.el));

  function applyFilter() {
    const needle = foldName(search.value);
    let shown = 0;
    for (const section of sections) {
      let inSection = 0;
      for (const row of section.rows) {
        const match = !needle || row.key.includes(needle);
        row.el.hidden = !match;
        if (match) inSection += 1;
      }
      section.count.textContent = `${groupDigits(inSection)}개`;
      if (section.el.tagName === 'SECTION') section.el.hidden = inSection === 0;
      shown += inSection;
    }
    status.textContent = shown === 0 ? '일치하는 종목이 없습니다.' : '';
  }
  search.addEventListener('input', applyFilter);
  applyFilter();
}

async function renderOne(container, name) {
  const summary = h('div', { class: 'inst-sum' });
  const tradeCount = h('p', { class: 'hint', role: 'status' });
  const photoCount = h('p', { class: 'hint', role: 'status' });
  const photoBox = h('div');
  // 거래 순서(F25): 거래 내역과 같은 기억 값(F22). 주소에는 싣지 않는다.
  let order = rememberedOrder() || 'desc';
  const query = { instrument: name, order: order === 'asc' ? 'asc' : undefined };
  const allLink = h('a', { class: 'btn btn-small card-head-link', href: tradesHash({ instrument: name, order }), hidden: true }, '거래 내역에서 보기');
  const orderBtn = h('button', { type: 'button', class: 'btn btn-small order-toggle', hidden: true });
  function syncOrderBtn() {
    const next = order === 'asc' ? 'desc' : 'asc';
    orderBtn.setAttribute('aria-label', `순서: ${ORDER_TEXT[order]}. 누르면 ${ORDER_TEXT[next]}으로 바꿉니다.`);
    orderBtn.replaceChildren(ORDER_TEXT[order], h('span', { 'aria-hidden': 'true' }, order === 'asc' ? ' ↑' : ' ↓'));
    allLink.setAttribute('href', tradesHash({ instrument: name, order }));
  }
  syncOrderBtn();
  let lastTotal = null;
  const countText = (total) =>
    typeof total === 'number' && total > 0 ? `거래 ${groupDigits(total)}건 · ${order === 'asc' ? '오래된 날짜부터' : '최근 날짜부터'}` : '';

  const pager = tradePager({
    query,
    pageSize: 20,
    groupByDate: true,
    rowOpts: { showInstrument: false, confirmable: true },
    onFirst: (total) => {
      lastTotal = total;
      tradeCount.textContent = countText(total);
      allLink.hidden = !(total > 0);
      orderBtn.hidden = !(total > 1);
    },
    onChange: () => loadSummary(),
    renderEmpty: () => h('p', { class: 'hint' }, '이 종목의 거래가 없습니다.'),
  });
  orderBtn.addEventListener('click', () => {
    order = order === 'asc' ? 'desc' : 'asc';
    rememberOrder(order);
    query.order = order === 'asc' ? 'asc' : undefined;
    syncOrderBtn();
    tradeCount.textContent = countText(lastTotal);
    pager.refresh();
  });

  // 배당금(F24): 이 종목에 기록이 있을 때만 합계와 줄. 옛 서버(배당금 API 없음)면 묶음이 없다.
  const divSum = h('p', { class: 'hint', role: 'status' });
  const divBlock = h('section', { class: 'card day-block dividend-block', hidden: true });
  // 종목 화면에서는 배당금만 부른다(F34: 같은 이름의 이자 기록은 섞지 않는다).
  const divPager = dividendPager({
    query: { instrument: name, kind: 'dividend' },
    pageSize: 20,
    onChange: () => loadSummary(),
    rowOpts: { showInstrument: false },
    renderEmpty: () => h('p', { class: 'hint' }, '이 종목의 배당금 기록이 없습니다.'),
    onFirst: (res) => {
      const total = typeof res.total === 'number' ? res.total : 0;
      divBlock.hidden = !(total > 0);
      divSum.textContent =
        total > 0 ? `${groupDigits(total)}건 · 합계 ${isNum(res.total_amount) ? formatWon(res.total_amount) : formatWon(null)}` : '';
    },
    onError: (err) => {
      if (isDividendsUnsupported(err)) {
        divBlock.hidden = true;
        return true;
      }
      divBlock.hidden = false;
      return false;
    },
  });
  divBlock.append(
    h('div', { class: 'block-head' }, h('h2', { class: 'block-title' }, '배당금'), h('div', { class: 'block-actions' }, h('a', { class: 'btn btn-small card-head-link', href: dividendsHash({ kind: 'dividend', view: 'list', instrument: name }) }, '배당금 목록'))),
    divSum,
    divPager.el,
  );

  const root = h(
    'section',
    { class: 'view' },
    h(
      'header',
      { class: 'view-head is-sub' },
      h('a', { class: 'btn icon-btn', href: '#/instruments', 'aria-label': '종목 목록' }, icon('back')),
      h('h1', { class: 'view-title' }, name),
      h('div', { class: 'head-actions' }, reportButton()),
    ),
    summary,
    h(
      'section',
      { class: 'card day-block' },
      h('div', { class: 'block-head' }, h('h2', { class: 'block-title' }, '거래'), h('div', { class: 'block-actions' }, orderBtn, allLink)),
      tradeCount,
      pager.el,
    ),
    divBlock,
    h('section', { class: 'day-block' }, h('h2', { class: 'block-title' }, '캡처'), photoCount, photoBox),
  );
  container.replaceChildren(root);

  let summaryToken = 0;
  async function loadSummary() {
    summaryToken += 1;
    const token = summaryToken;
    let dash;
    // 이 종목의 전체 기간 배당금(F35). 못 읽으면 배당금 줄만 뺀다.
    const divTotals = dividendTotalsByName({}).catch(() => null);
    try {
      dash = await getDashboard({});
    } catch {
      if (token === summaryToken) summary.replaceChildren();
      return;
    }
    const totals = await divTotals;
    if (token !== summaryToken) return;
    const key = foldName(name);
    const row = (Array.isArray(dash.by_instrument) ? dash.by_instrument : []).find(
      (r) => r && typeof r.name === 'string' && foldName(r.name) === key,
    );
    if (!row) {
      summary.replaceChildren();
      return;
    }
    const line = (label, value, cls = '') => h('div', { class: `sum-row ${cls}`.trim() }, h('dt', null, label), h('dd', { class: 'num' }, value));
    const dividend = totals ? (totals.get(key) ?? null) : undefined;
    const realized = num(row.realized_pnl);
    summary.replaceChildren(
      h(
        'section',
        { class: 'card summary', 'aria-label': `${name} 거래 요약` },
        h('p', { class: 'summary-label' }, '실현손익 (전체 기간)'),
        h('p', { class: 'summary-hero' }, pnlNode(num(row.realized_pnl), '', row.return_rate)),
        h(
          'dl',
          { class: 'sum-rows' },
          line('매수 금액', formatWon(num(row.buy_amount))),
          line('매도 금액', formatWon(num(row.sell_amount))),
          dividend === undefined ? null : line('배당금', isNum(dividend) ? incomeNode(dividend) : '—', 'sum-row-dividend'),
          line('거래', formatCount(num(row.trades))),
          line('마지막 거래', isValidYmd(row.last_date) ? formatDateWeekday(row.last_date) : '—'),
          // 배당금이 있을 때만. 판 적이 없으면 실현손익을 0으로 보고, 팔았는데 실현손익을 모르면 합도 모른다(—).
          isNum(dividend)
            ? line(
                '실현손익 + 배당금',
                isNum(realized) || !(num(row.sell_amount) > 0) ? pnlNode((realized ?? 0) + dividend) : '—',
                'sum-row-total',
              )
            : null,
        ),
      ),
    );
  }

  const photos = captureGrid({
    query: { instrument: name },
    // 서버가 가장 최근 기록 날짜 내림차순으로 준다. 달별로 나눠 보여 준다.
    group: 'month',
    onFirst: (total) => {
      if (total > 0) photoCount.textContent = `캡처 ${total}장 · 최근 날짜부터`;
    },
    renderEmpty: () => h('p', { class: 'hint' }, '이 종목에 연결된 캡처가 없습니다.'),
  });
  photoBox.replaceChildren(photos.el);
  loadSummary();
  await Promise.all([pager.load(), photos.load(), divPager.load()]);
}
