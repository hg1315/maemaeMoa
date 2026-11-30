// 종목별: 종목 목록(이름 검색, 최근순)과 한 종목의 거래·사진.
// 목록에는 사진에 연결된 종목과 거래에만 있는 종목을 함께 보여 준다(같은 종목 판정은 대소문자·공백 무시).

import { h } from './dom.js';
import { getDashboard, getInstrumentMap, getInstruments } from './state.js';
import { captureGrid } from './grid.js';
import { icon } from './icons.js';
import { reportButton } from './issues.js';
import { foldName, formatCount, formatWon, groupDigits, isNum } from './format.js';
import { formatDateWeekday, isValidYmd } from './dates.js';
import { openTradeDialog, pnlNode, tradePager } from './trades.js';
import { tradesHash } from './view-trades.js';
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
const label = (key) => (CATEGORIES.find(([k]) => k === key) || [key, key])[1];

export function instrumentHash(name) {
  return `#/instruments/${encodeURIComponent(name)}`;
}

function num(n) {
  return isNum(n) ? n : null;
}

export async function renderInstruments(container, route) {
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
  else await renderList(container, route);
}

/**
 * 사진 종목과 거래 종목을 합친다. 정렬: 최근 날짜 내림차순(없으면 맨 뒤), 그다음 이름.
 * 구분(F23)은 서버가 준 값만 쓴다: 사진 종목(/api/instruments)과 지도 종목(/api/instruments/map)의 category.
 * 거래에만 있는 종목은 대시보드 응답에 구분이 없어 지도 종목에서 찾고, 어디에도 없으면 null(지어내지 않는다).
 */
function mergeInstruments(photoItems, tradeRows, mapItems = []) {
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
    });
  }
  for (const row of tradeRows) {
    if (!row || typeof row.name !== 'string' || !row.name) continue;
    const key = foldName(row.name);
    const entry = map.get(key) || { name: row.name, photos: null, trades: null, latest: null };
    entry.trades = num(row.trades);
    if (isValidYmd(row.last_date) && (!entry.latest || row.last_date > entry.latest)) entry.latest = row.last_date;
    map.set(key, entry);
  }
  for (const [key, entry] of map) entry.category = cats.get(key) || null;
  return [...map.values()].sort((a, b) => {
    if (a.latest !== b.latest) {
      if (!a.latest) return 1;
      if (!b.latest) return -1;
      return a.latest < b.latest ? 1 : -1;
    }
    return a.name.localeCompare(b.name, 'ko');
  });
}

async function renderList(container, route) {
  // 구분(F23): 주소 → 기억 → 전체. 목록은 한 번 받은 종목을 화면에서 거르고, 전체는 개별주·ETF 두 묶음으로 나눈다.
  const category = resolveCategory(route.params);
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
    h('header', { class: 'view-head' }, h('h1', { class: 'view-title' }, '종목'), h('p', { class: 'hint' }, '최근순')),
    viewSwitch('list'),
    categorySwitch(category, (key) => instrumentsHash({ view: 'list', category: key })),
    h('label', { class: 'search-box', for: 'instrument-filter' }, icon('search', { size: 20 }), h('span', { class: 'visually-hidden' }, '종목 이름 검색'), search),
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
  const all = mergeInstruments(photoItems, tradeRows, mapItems);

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
  if (category !== 'all' && !known) {
    notice.textContent = CATEGORY_UNSUPPORTED_LIST;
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
    meta.push(item.latest ? `최근 ${formatDateWeekday(item.latest)}` : '날짜 없음');
    const el = h(
      'li',
      null,
      h(
        'a',
        { class: 'row-link has-avatar', href: instrumentHash(item.name) },
        h('span', { class: 'row-avatar', 'aria-hidden': 'true' }, [...item.name][0]),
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
  const addBtn = h('button', { type: 'button', class: 'btn btn-small' }, '거래 입력');
  const allLink = h('a', { class: 'btn btn-small', href: tradesHash({ instrument: name }), hidden: true }, '거래 내역에서 보기');

  const pager = tradePager({
    query: { instrument: name },
    pageSize: 20,
    groupByDate: true,
    rowOpts: { showInstrument: false, confirmable: true },
    onFirst: (total) => {
      tradeCount.textContent = typeof total === 'number' && total > 0 ? `거래 ${groupDigits(total)}건 · 최근 날짜부터` : '';
      allLink.hidden = !(total > 0);
    },
    onChange: () => loadSummary(),
    renderEmpty: () => h('p', { class: 'hint' }, '이 종목의 거래가 없습니다.'),
  });
  addBtn.addEventListener('click', () =>
    openTradeDialog({
      defaults: { instrument: name },
      onSaved: () => {
        pager.refresh();
        loadSummary();
      },
    }),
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
      h('div', { class: 'block-head' }, h('h2', { class: 'block-title' }, '거래'), h('div', { class: 'block-actions' }, allLink, addBtn)),
      tradeCount,
      pager.el,
    ),
    h('section', { class: 'day-block' }, h('h2', { class: 'block-title' }, '캡처'), photoCount, photoBox),
  );
  container.replaceChildren(root);

  let summaryToken = 0;
  async function loadSummary() {
    summaryToken += 1;
    const token = summaryToken;
    let dash;
    try {
      dash = await getDashboard({});
    } catch {
      if (token === summaryToken) summary.replaceChildren();
      return;
    }
    if (token !== summaryToken) return;
    const key = foldName(name);
    const row = (Array.isArray(dash.by_instrument) ? dash.by_instrument : []).find(
      (r) => r && typeof r.name === 'string' && foldName(r.name) === key,
    );
    if (!row) {
      summary.replaceChildren();
      return;
    }
    const line = (label, value) => h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', { class: 'num' }, value));
    summary.replaceChildren(
      h(
        'section',
        { class: 'card summary', 'aria-label': `${name} 거래 요약` },
        h('p', { class: 'summary-label' }, '실현손익 (전체 기간)'),
        h('p', { class: 'summary-hero' }, pnlNode(num(row.realized_pnl))),
        h(
          'dl',
          { class: 'sum-rows' },
          line('매수 금액', formatWon(num(row.buy_amount))),
          line('매도 금액', formatWon(num(row.sell_amount))),
          line('거래', formatCount(num(row.trades))),
          line('마지막 거래', isValidYmd(row.last_date) ? formatDateWeekday(row.last_date) : '—'),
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
  await Promise.all([pager.load(), photos.load()]);
}
