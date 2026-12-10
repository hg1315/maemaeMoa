// 종목 지도(계약 "종목 지도 › 화면"): 내 기록의 종목을 트리맵으로 한눈에 본다.
// 칸 크기 = 그 종목에 들어간 돈(보유 원가·매수 금액·거래 수), 칸 색 = 내 실현 손익(시세가 아니다).
// SVG만 쓰고(라이브러리 없음), 색은 class로 주며(인라인 style 없음), 글자는 textContent로만 넣는다.

import { h } from './dom.js';
import { svg } from './charts.js';
import { getInstrumentMap } from './state.js';
import { formatDateWeekday, periodRange, todayYmd } from './dates.js';
import { NONE, foldName, formatCompact, formatCount, formatPercent, formatPnl, formatShares, formatWon, groupDigits, isNum } from './format.js';
import { dataTable } from './table.js';
import { inflateSmall, squarify } from './treemap.js';
import { dividendTotalsByName, incomeNode } from './dividends.js';
import { baselineCostRow, baselineRow } from './holding-baseline.js';
import { excludedTradesNote } from './excluded-trades.js';

const VIEWS = [
  ['map', '지도'],
  ['list', '목록'],
];
const SIZES = [
  ['cost', '보유 원가'],
  ['buy', '매수 금액'],
  ['trades', '거래 수'],
];
const COLORS = [
  ['rate', '실현 수익률'],
  ['pnl', '실현손익'],
];
// 종목 화면만의 기간(계약 F14). 공용 PERIODS(홈·거래 내역)는 그대로 둔다. 누적('all')은 예전 전체와 같고 기본값이다.
// 최근 3개월은 없다: 예전 period=3m 주소는 모르는 값으로 보고 누적으로 연다.
const MAP_PERIODS = [
  ['today', '오늘'],
  ['month', '이번 달'],
  ['year', '올해'],
  ['all', '누적'],
];
const PERIOD_KEYS = MAP_PERIODS.map(([key]) => key);
const MIN_SIDE = 24; // 작은 칸의 짧은 변(px). 이보다 작아지면 값을 키워 그린다(그렇게 했다고 밝힌다).
const GROUP_LABEL_H = 18;
const GAP = 1;
// 색 단계: 실현 수익률은 2·5·10·20% 경계, 실현손익은 지도에서 가장 큰 손익 대비 10·25·50·75%.
const RATE_STEPS = [0.02, 0.05, 0.1, 0.2];
const PNL_STEPS = [0.1, 0.25, 0.5, 0.75];
const NOTE = '크기는 기록된 거래로 계산한 값이고, 색은 시세가 아니라 내 실현 손익입니다.';
const CATEGORY_UNSUPPORTED = '이 서버는 개별주·ETF 구분을 아직 알려 주지 않아 전체 종목을 보여 줍니다.';
const DETAIL_HINT = '칸을 누르면 그 종목 화면으로 갑니다. 길게 누르거나 초점을 주면 자세한 값이 여기에 나옵니다.';
const LONG_PRESS_MS = 450;

const label = (pairs, key) => (pairs.find(([k]) => k === key) || [key, key])[1];

/** 종목 기간 → {from, to}. 오늘은 서울 날짜 하루(from = to), 이번 달·올해는 공용 범위, 누적은 빈 값(날짜 조건 없음). */
function mapPeriodRange(period, today) {
  if (period === 'today') return { from: today, to: today };
  return periodRange(period, today);
}

// ---------- 설정 기억(계약 '종목 지도' 설정 기억) ----------
// 지도에서 마지막으로 고른 기간·크기 기준·색 기준·범위와 종목 화면의 지도/목록을 이 기기의 localStorage에만 둔다(서버 저장 없음).
// 주소에 값이 있으면 주소가 우선이고 그 값을 새로 기억한다. 주소에 없으면 기억한 값, 그것도 없으면 기본값으로 연다.
// 모르는 값·깨진 기억은 버리고, 저장소를 못 쓰면 기억 없이 지금처럼 동작한다.
// 종목 구분(F23 `전체 / 개별주 / ETF`)도 같은 기억에 둔다(지도·목록 모두, 로그아웃해도 유지).
const SETTINGS_KEY = 'moa-map-settings';
const SCOPES = ['all', 'confirmed'];
export const CATEGORIES = [
  ['all', '전체'],
  ['stock', '개별주'],
  ['etf', 'ETF'],
];
const CATEGORY_KEYS = CATEGORIES.map(([key]) => key);
const DEFAULTS = { period: 'all', size: 'cost', color: 'rate', scope: 'all', category: 'all' };
const VALID = {
  view: (v) => VIEWS.some(([k]) => k === v),
  period: (v) => PERIOD_KEYS.includes(v),
  size: (v) => SIZES.some(([k]) => k === v),
  color: (v) => COLORS.some(([k]) => k === v),
  scope: (v) => SCOPES.includes(v),
  category: (v) => CATEGORY_KEYS.includes(v),
};

/** 서버가 준 종목 구분(stock|etf). 없거나 모르는 값(옛 서버)이면 null. */
export function categoryOf(item) {
  return item && (item.category === 'stock' || item.category === 'etf') ? item.category : null;
}

/** 주소의 구분 → 기억 → 전체. 주소에서 온 값은 기억한다(지도·목록 공용). */
export function resolveCategory(params) {
  const asked = params.get('category');
  if (CATEGORY_KEYS.includes(asked)) {
    rememberMapSettings({ category: asked });
    return asked;
  }
  return rememberedMapSettings().category || 'all';
}

/** 아는 키의 아는 값만 남긴다. */
function cleanSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, ok] of Object.entries(VALID)) if (typeof raw[key] === 'string' && ok(raw[key])) out[key] = raw[key];
  return out;
}

/** 이 기기에 기억한 지도 설정({view, period, size, color, scope} 중 있는 것만). 깨졌거나 못 읽으면 {}. */
export function rememberedMapSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw === null ? {} : cleanSettings(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** 고른 값을 기억에 더한다(모르는 값은 버린다). */
export function rememberMapSettings(values) {
  const next = { ...rememberedMapSettings(), ...cleanSettings(values) };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // 저장소를 못 써도 주소의 값으로 그대로 동작한다.
  }
}

/** 지도 설정: 주소의 아는 값 → 기억 → 기본값. 주소에서 온 값은 새로 기억한다. */
export function resolveMapSettings(params) {
  const fromUrl = cleanSettings({ period: params.get('period'), size: params.get('size'), color: params.get('color'), scope: params.get('scope') });
  if (Object.keys(fromUrl).length) rememberMapSettings(fromUrl);
  const saved = rememberedMapSettings();
  const pick = (key) => fromUrl[key] || saved[key] || DEFAULTS[key];
  return { period: pick('period'), size: pick('size'), color: pick('color'), scope: pick('scope') };
}

/**
 * 종목 탭 주소. view=map일 때만 기간·기준을 싣는다.
 * explicit: 지도에서 값을 바꿀 때처럼 기본값까지 모두 싣는다(주소가 우선하고 기억되게). 없으면 기본값은 빼서,
 * 기간·기준이 없는 주소(`지도 / 목록` 전환 등)는 기억한 값으로 열린다.
 * category(F23)는 개별주·ETF일 때만 싣는다(지도·목록 모두). 전체로 바꿀 때는 구분 전환이 누르는 순간 먼저 기억한다.
 */
export function instrumentsHash({ view = 'map', period = 'all', size = 'cost', color = 'rate', scope = 'all', category = 'all', explicit = false } = {}) {
  const q = new URLSearchParams({ view });
  if (view === 'map') {
    if (explicit || period !== 'all') q.set('period', period);
    if (explicit || size !== 'cost') q.set('size', size);
    if (explicit || color !== 'rate') q.set('color', color);
  }
  if (explicit && view === 'map') q.set('scope', scope === 'confirmed' ? 'confirmed' : 'all');
  else if (scope === 'confirmed') q.set('scope', 'confirmed');
  if (category === 'stock' || category === 'etf') q.set('category', category);
  return `#/instruments?${q}`;
}

/**
 * 종목 탭의 `전체 / 개별주 / ETF` 전환(지도·목록 공용, F23). hashFor(key)는 그 구분의 주소.
 * 누르는 순간 고른 구분을 기억한다(전체는 주소에 싣지 않으므로).
 */
export function categorySwitch(current, hashFor) {
  return h(
    'nav',
    { class: 'segmented segmented-fill seg-3 category-switch', 'aria-label': '종목 구분' },
    CATEGORIES.map(([key, text]) =>
      h('a', {
        class: 'seg-btn',
        href: hashFor(key),
        'aria-current': key === current ? 'page' : null,
        onclick: () => rememberMapSettings({ category: key }),
      }, text)),
  );
}

function oneHash(name) {
  return `#/instruments/${encodeURIComponent(name)}`;
}

/** 종목 탭 맨 위의 `지도 / 목록` 전환(목록 화면도 쓴다). */
export function viewSwitch(current) {
  return h(
    'nav',
    { class: 'segmented segmented-fill seg-2 map-switch', 'aria-label': '종목 보기' },
    VIEWS.map(([key, text]) => h('a', { class: 'seg-btn', href: instrumentsHash({ view: key }), 'aria-current': key === current ? 'page' : null }, text)),
  );
}

/** 주소에 view가 없을 때: 지도에 오를 종목이 둘 이상이면 지도, 아니면 목록(계약). */
export async function preferredView() {
  try {
    const res = await getInstrumentMap({});
    return Array.isArray(res.items) && res.items.length >= 2 ? 'map' : 'list';
  } catch {
    return 'list';
  }
}

function num(n) {
  return isNum(n) ? n : null;
}

// SVG 글자는 넘쳐도 잘리지 않으므로 폭을 어림한다(한글 1em, 영문 대문자·% 약 0.68em, 그 밖 약 0.58em).
function charWidth(ch, fontSize) {
  if (ch.codePointAt(0) >= 0x1100) return fontSize;
  if (/[A-Z%]/.test(ch)) return fontSize * 0.68;
  return fontSize * 0.58;
}

export function textWidth(text, fontSize) {
  let total = 0;
  for (const ch of text) total += charWidth(ch, fontSize);
  return total;
}

/** 이름을 폭에 맞게 줄인다(끝에 …). 두 글자도 남지 않으면 빈 문자열(한 글자는 알아볼 수 없다). */
export function fitName(text, maxWidth, fontSize) {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const ellipsis = fontSize * 0.9;
  let used = 0;
  let out = '';
  for (const ch of text) {
    if (used + charWidth(ch, fontSize) + ellipsis > maxWidth) break;
    used += charWidth(ch, fontSize);
    out += ch;
  }
  return [...out].length >= 2 ? `${out}…` : '';
}

/** 숫자는 자르면 다른 값으로 읽히므로, 다 들어갈 때만 쓴다. */
export function fitsWhole(text, maxWidth, fontSize) {
  return textWidth(text, fontSize) <= maxWidth;
}

function stepClass(value, mode, maxAbsPnl) {
  if (!isNum(value)) return 'tm-none';
  if (value === 0) return 'tm-zero';
  const size = mode === 'rate' ? Math.abs(value) : maxAbsPnl > 0 ? Math.abs(value) / maxAbsPnl : 1;
  const steps = mode === 'rate' ? RATE_STEPS : PNL_STEPS;
  const index = steps.findIndex((edge) => size < edge);
  return `${value > 0 ? 'tm-up' : 'tm-down'}-${index === -1 ? 5 : index + 1}`;
}

function sizeOf(item, size) {
  const value = size === 'cost' ? item.cost : size === 'buy' ? item.buy_amount : item.trades;
  return num(value);
}

function sizeText(value, size) {
  return size === 'trades' ? formatCount(value) : formatWon(value);
}

function colorOf(item, color) {
  return num(color === 'rate' ? item.return_rate : item.realized_pnl);
}

function colorText(value, color) {
  if (!isNum(value)) return NONE;
  return color === 'rate' ? formatPercent(value, 1, true) : formatCompact(value).text;
}

function pnlSpan(n) {
  const { text, cls } = formatPnl(n);
  return h('span', { class: cls }, text);
}

/** 지도와 같은 기간의 그 종목 배당금(F35). divTotals가 없으면(요약 API 없음·실패) undefined로 줄·열을 뺀다. */
function dividendOf(item, divTotals) {
  if (!divTotals) return undefined;
  const value = divTotals.get(foldName(item.name));
  return isNum(value) ? value : null;
}

function detailNode(item, divTotals, onChanged) {
  const row = (term, value) => h('div', { class: 'sum-row holding-metric' }, h('dt', null, term), h('dd', { class: 'num' }, value));
  const dividend = dividendOf(item, divTotals);
  const nodes = [
    h('p', { class: 'map-detail-title' }, h('strong', null, item.name), h('span', { class: 'map-detail-group' }, item.group)),
    h(
      'dl',
      { class: 'sum-rows map-detail-rows' },
      baselineCostRow(item, { onChanged, className: 'sum-row', label: '보유 원가' }),
      row('보유 수량', formatShares(num(item.quantity))),
      row('평균 단가', formatWon(num(item.avg_price))),
      row('매수 금액', formatWon(num(item.buy_amount))),
      row('실현손익', pnlSpan(num(item.realized_pnl))),
      row('실현 수익률', formatPercent(num(item.return_rate), 1, true)),
      dividend === undefined ? null : row('배당금', isNum(dividend) ? incomeNode(dividend) : '—'),
      row('거래', formatCount(num(item.trades))),
    ),
  ];
  if (item.complete === false) nodes.push(h('p', { class: 'hint' }, '기록에 빠진 값(수량·금액·단가)이 있어 보유 추정이 정확하지 않습니다.'));
  nodes.push(baselineRow(item, { onChanged }));
  nodes.push(h('a', { class: 'btn btn-small', href: oneHash(item.name) }, '종목 화면 열기'));
  return nodes.filter(Boolean);
}

function legendNode(color, maxAbsPnl) {
  const swatch = (cls) => h('span', { class: `tm-swatch ${cls}`, 'aria-hidden': 'true' });
  const scale = h(
    'div',
    { class: 'map-legend-scale', role: 'img', 'aria-label': '색 범례: 왼쪽으로 갈수록 손실이 크고(파랑), 오른쪽으로 갈수록 이익이 크다(빨강)' },
    [5, 4, 3, 2, 1].map((n) => swatch(`tm-down-${n}`)),
    swatch('tm-zero'),
    [1, 2, 3, 4, 5].map((n) => swatch(`tm-up-${n}`)),
  );
  const steps =
    color === 'rate'
      ? `색 단계 경계: ${RATE_STEPS.map((s) => `${Math.round(s * 100)}%`).join(' · ')}`
      : maxAbsPnl > 0
        ? `색 단계 경계: 가장 큰 손익(${formatCompact(maxAbsPnl).text.replace('+', '')}원)의 ${PNL_STEPS.map((s) => `${Math.round(s * 100)}%`).join(' · ')}`
        : '';
  return [
    h('div', { class: 'map-legend-row' }, h('span', { class: 'map-legend-end' }, '손실'), scale, h('span', { class: 'map-legend-end' }, '이익')),
    h(
      'p',
      { class: 'hint map-legend-text' },
      h('span', { class: 'map-legend-item' }, swatch('tm-zero'), '0'),
      h('span', { class: 'map-legend-item' }, swatch('tm-none'), '값 없음'),
      steps ? h('span', null, steps) : null,
    ),
  ];
}

/**
 * 전체 보기의 목록·표를 `개별주`·`ETF` 묶음으로 나눈다(F23). 빈 묶음은 빼고, 구분을 모르는 종목(옛 서버·어긋난 응답)은
 * 지어내지 않고 '구분 없음' 묶음에 둔다. 구분이 하나도 없으면(옛 서버) 나누지 않고 null.
 */
export function splitByCategory(items, catOf = categoryOf) {
  if (!items.some((item) => catOf(item))) return null;
  return [
    ['stock', '개별주'],
    ['etf', 'ETF'],
    [null, '구분 없음'],
  ]
    .map(([key, name]) => ({ key, name, items: items.filter((item) => catOf(item) === key) }))
    .filter((group) => group.items.length > 0);
}

function tableNode(items, size, category = 'all', divTotals = null) {
  const columns = [
    { label: '종목', cell: (r) => h('a', { class: 'map-name-link', href: oneHash(r.name) }, r.name) },
    { label: '묶음', cell: (r) => r.group },
    { label: '보유 원가', cls: 'num', cell: (r) => formatWon(num(r.cost)) },
    { label: '매수 금액', cls: 'num', cell: (r) => formatWon(num(r.buy_amount)) },
    { label: '실현손익', cls: 'num', cell: (r) => pnlSpan(num(r.realized_pnl)) },
    { label: '실현 수익률', cls: 'num', cell: (r) => formatPercent(num(r.return_rate), 1, true) },
    divTotals
      ? { label: '배당금', cls: 'num', cell: (r) => (isNum(dividendOf(r, divTotals)) ? incomeNode(dividendOf(r, divTotals)) : '—') }
      : null,
    { label: '거래', cls: 'num', cell: (r) => formatCount(num(r.trades)) },
  ].filter(Boolean);
  const basis = `${label(SIZES, size)} 기준`;
  // 전체 보기: 개별주·ETF 표를 나눠 보인다(묶음마다 머리글과 종목 수). 거른 보기·옛 서버는 표 하나.
  const groups = category === 'all' ? splitByCategory(items) : null;
  const tables = groups
    ? groups.map((group) =>
      h(
        'section',
        { class: 'map-table-group' },
        h('h3', { class: 'group-title' }, `${group.name} ${groupDigits(group.items.length)}개`),
        dataTable({ caption: `종목 지도 값, ${group.name}, ${basis}`, columns, rows: group.items }),
      ))
    : [dataTable({ caption: `종목 지도 값${category === 'all' ? '' : `, ${label(CATEGORIES, category)}`}, ${basis}`, columns, rows: items })];
  return h(
    'details',
    { class: 'card map-table' },
    h('summary', { class: 'map-table-summary' }, `표로 보기 (${groupDigits(items.length)}개 종목)`),
    ...tables,
  );
}

export async function renderMap(container, route) {
  // 주소 → 기억 → 기본값(설정 기억). 예전 period=3m 같은 모르는 값은 버리고 기억(없으면 누적)으로 연다.
  const { period, size, color, scope } = resolveMapSettings(route.params);
  // 구분(F23): 개별주·ETF로 거르면 서버가 거른 종목만 돌려주고, 칸 크기·색은 그 종목들끼리 다시 계산된다(아래 drawn·maxAbsPnl).
  const category = resolveCategory(route.params);
  const state = { view: 'map', period, size, color, scope, category };
  const range = mapPeriodRange(period, todayYmd());
  // 지도에서 바꾼 값은 주소에 모두 싣는다: 주소가 우선이고, 열 때 그 값을 기억한다.
  const link = (over) => instrumentsHash({ ...state, ...over, explicit: true });

  // 지도가 주인공이다: `지도 / 목록` 바로 아래, 한 줄의 칩(기간·크기·색) 다음에 지도를 둔다.
  // 지도 아래로 전환을 내리는 방식과 스크린샷으로 비교했다(L6): 칩은 지도를 첫 화면에 둔 채 지금 고른 것을 보여 주고
  // 한 번에 바꿀 수 있다. 아래로 내리면 바꾸려고 범례·안내를 지나 한참 내려가야 한다.
  const chip = (aria, pairs, key, current) => {
    const select = h(
      'select',
      { class: 'map-chip-select', 'aria-label': aria },
      pairs.map(([k, text]) => h('option', { value: k, selected: k === current }, text)),
    );
    select.addEventListener('change', () => {
      location.hash = link({ [key]: select.value });
    });
    return h('span', { class: 'map-chip' }, select);
  };
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const frame = h('div', { class: 'map-frame' });
  const detail = h('div', { class: 'map-detail', role: 'status', 'aria-live': 'polite' }, h('p', { class: 'hint' }, DETAIL_HINT));
  const legend = h('div', { class: 'map-legend' });
  const notes = h('div', { class: 'map-notes' });
  const asOf = range.to ? `${formatDateWeekday(range.to)} 기준` : '오늘 기준';
  const basis = h('p', { class: 'hint map-note' }, `보유 원가·수량은 ${asOf}, 매수 금액·실현손익은 고른 기간의 거래입니다.`);
  const card = h('section', { class: 'card map-card', hidden: true }, frame, detail, legend, basis, notes, h('p', { class: 'hint map-note' }, NOTE));
  const tableBox = h('div');
  // 구분이 없는 옛 서버 응답에서 개별주·ETF를 골랐을 때만 채운다.
  const categoryNotice = h('p', { class: 'notice notice-soft', hidden: true });
  const chipRow = h(
    'div',
    { class: 'map-chips' },
    chip('기간', MAP_PERIODS, 'period', period),
    chip('크기 기준', SIZES, 'size', size),
    chip('색 기준', COLORS, 'color', color),
  );
  const root = h(
    'section',
    { class: 'view map-view' },
    h(
      'header',
      { class: 'view-head' },
      h('h1', { class: 'view-title' }, '종목'),
      // 범위도 기억되므로 '확인된 거래만'이 남아 있으면 화면에서 되돌릴 길을 둔다.
      scope === 'confirmed'
        ? h('p', { class: 'hint' }, '확인된 거래만 ', h('a', { class: 'btn btn-small', href: link({ scope: 'all' }) }, '전체 거래로 보기'))
        : null,
    ),
    viewSwitch('map'),
    categorySwitch(category, (key) => link({ category: key })),
    chipRow,
    categoryNotice,
    status,
    card,
    tableBox,
  );
  container.replaceChildren(root);

  let data;
  // 같은 기간의 종목별 배당금(F35). 실패하면 배당금 열·줄만 숨긴다.
  const divTotalsPromise = dividendTotalsByName(range).catch(() => null);
  try {
    data = await getInstrumentMap({
      from: range.from,
      to: range.to,
      scope: scope === 'confirmed' ? 'confirmed' : undefined,
      category: category === 'all' ? undefined : category,
    });
  } catch (err) {
    status.textContent = err.message;
    return;
  }
  const all = (Array.isArray(data.items) ? data.items : []).filter((item) => item && typeof item.name === 'string' && item.name);
  const divTotals = await divTotalsPromise;
  // 서버가 이미 걸렀다. 구분이 실린 응답이면 한 번 더 맞춰 보고, 구분이 하나도 없는 옛 서버 응답이면 거를 수 없다고 알린다.
  const known = all.some((item) => categoryOf(item));
  const unsupported = category !== 'all' && all.length > 0 && !known;
  const items = category === 'all' || !known ? all : all.filter((item) => categoryOf(item) === category);
  const excluded = data.excluded && isNum(data.excluded.no_instrument) ? data.excluded.no_instrument : 0;
  const excludedNote = excludedTradesNote(excluded, { context: 'map', from: range.from, to: range.to, scope });
  if (unsupported) {
    categoryNotice.textContent = CATEGORY_UNSUPPORTED;
    categoryNotice.hidden = false;
  }
  const categoryName = label(CATEGORIES, category);

  if (!items.length) {
    status.textContent = '';
    card.hidden = false;
    frame.replaceChildren(
      h(
        'p',
        { class: 'empty' },
        category !== 'all'
          ? period === 'all' ? `거래하거나 보유한 ${categoryName} 종목이 없습니다.` : `이 기간에 거래하거나 보유한 ${categoryName} 종목이 없습니다.`
          : period === 'all' ? '아직 거래가 있는 종목이 없습니다. 거래를 입력하거나 체결 캡처를 올리면 지도가 생깁니다.' : '이 기간에 거래하거나 보유한 종목이 없습니다.',
      ),
    );
    detail.hidden = true;
    notes.replaceChildren(...[excludedNote, h('a', { class: 'btn btn-small', href: instrumentsHash({ view: 'list' }) }, '목록 보기')].filter(Boolean));
    return;
  }

  const drawn = items.filter((item) => (sizeOf(item, size) || 0) > 0);
  const missing = items.filter((item) => !((sizeOf(item, size) || 0) > 0));
  const maxAbsPnl = Math.max(0, ...drawn.map((item) => Math.abs(num(item.realized_pnl) || 0)));
  const inflatedNote = h('p', { class: 'hint', hidden: true }, '작은 종목은 보이도록 키웠습니다. 칸 넓이가 값과 정확히 비례하지는 않습니다.');
  const MISSING_NAMES = 20; // 나머지는 아래 표에 있다
  const missingNote = missing.length
    ? h(
        'p',
        { class: 'hint map-missing' },
        `지도에 없는 종목 ${groupDigits(missing.length)}개(${label(SIZES, size)} 값이 없거나 0): `,
        ...missing.slice(0, MISSING_NAMES).flatMap((item, i) => [i ? ', ' : '', h('a', { href: oneHash(item.name) }, item.name)]),
        missing.length > MISSING_NAMES ? ` 외 ${groupDigits(missing.length - MISSING_NAMES)}개(표로 보기에 모두 있습니다)` : '',
      )
    : null;
  status.textContent = '';
  card.hidden = false;
  legend.replaceChildren(...legendNode(color, maxAbsPnl));
  notes.replaceChildren(...[inflatedNote, missingNote, excludedNote].filter(Boolean));
  tableBox.replaceChildren(tableNode(items, size, category, divTotals));

  if (!drawn.length) {
    frame.replaceChildren(h('p', { class: 'empty' }, `${label(SIZES, size)} 값이 있는 종목이 없어 지도를 그릴 수 없습니다. 다른 크기 기준을 골라 보세요.`));
    detail.hidden = true;
    return;
  }

  function showDetail(item) {
    // 맞춘 뒤에는 지도를 다시 그린다(원가 크기·평균 단가가 바뀐다).
    detail.replaceChildren(...detailNode(item, divTotals, () => renderMap(container, route)));
  }

  function cellNode(item, c) {
    const x = c.x + GAP;
    const y = c.y + GAP;
    const w = Math.max(0, c.w - GAP * 2);
    const hgt = Math.max(0, c.h - GAP * 2);
    const sizeValue = sizeOf(item, size);
    const value = colorOf(item, color);
    const shown = colorText(value, color);
    const cell = svg('a', {
      href: oneHash(item.name),
      class: `tm-cell ${stepClass(value, color, maxAbsPnl)}`,
      'aria-label': `${item.name}, ${label(SIZES, size)} ${sizeText(sizeValue, size)}, ${label(COLORS, color)} ${shown}`,
    });
    cell.appendChild(svg('rect', { x, y, width: w, height: hgt, rx: 4 }));
    const big = w >= 120 && hgt >= 64;
    const nameSize = big ? 15 : 12;
    const valueSize = big ? 14 : 11;
    const pad = big ? 8 : 5;
    const nameText = fitName(item.name, w - pad * 2, nameSize);
    if (nameText && hgt >= nameSize + valueSize + pad * 2 + 3) {
      cell.appendChild(svg('text', { x: x + pad, y: y + pad + nameSize * 0.9, class: 'tm-name', 'font-size': nameSize }, nameText));
      if (fitsWhole(shown, w - pad * 2, valueSize)) {
        cell.appendChild(svg('text', { x: x + pad, y: y + pad + nameSize + valueSize + 2, class: 'tm-value', 'font-size': valueSize }, shown));
      }
    } else if (nameText && hgt >= nameSize + pad * 1.5) {
      cell.appendChild(svg('text', { x: x + pad, y: y + hgt / 2 + nameSize * 0.35, class: 'tm-name', 'font-size': nameSize }, nameText));
    }
    // 누름: 기본은 링크(그 종목 화면). 길게 누르면 자세한 값만 보여 주고 이동하지 않는다.
    let timer = 0;
    let held = false;
    const cancel = () => clearTimeout(timer);
    cell.addEventListener('focus', () => showDetail(item));
    cell.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') showDetail(item);
    });
    cell.addEventListener('pointerdown', () => {
      held = false;
      cancel();
      timer = setTimeout(() => {
        held = true;
        showDetail(item);
      }, LONG_PRESS_MS);
    });
    cell.addEventListener('pointerup', cancel);
    cell.addEventListener('pointerleave', cancel);
    cell.addEventListener('pointercancel', cancel);
    cell.addEventListener('contextmenu', (e) => e.preventDefault());
    cell.addEventListener('click', (e) => {
      if (held) {
        e.preventDefault();
        held = false;
      }
    });
    return cell;
  }

  // 묶음(KOSPI 주식·KOSDAQ 주식·ETF·기타)별로 구획하고, 묶음 안에서 큰 종목부터(키보드 순서도 같다).
  const groups = [];
  for (const item of drawn) {
    let group = groups.find((g) => g.name === item.group);
    if (!group) {
      group = { name: typeof item.group === 'string' && item.group ? item.group : '기타', items: [], total: 0 };
      groups.push(group);
    }
    group.items.push(item);
    group.total += sizeOf(item, size);
  }
  groups.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ko'));
  for (const group of groups) group.items.sort((a, b) => sizeOf(b, size) - sizeOf(a, size) || a.name.localeCompare(b.name, 'ko'));

  let lastWidth = 0;
  function draw() {
    const width = Math.floor(frame.clientWidth);
    if (!width || width === lastWidth) return;
    lastWidth = width;
    const height = Math.round(Math.min(560, Math.max(260, width * (width < 600 ? 1.1 : 0.62))));
    const outer = { x: 0, y: 0, w: width, h: height };
    // 묶음 구획은 이름 줄(GROUP_LABEL_H)과 작은 칸 한 줄이 들어갈 만큼은 되게 한다(여유 8px).
    const groupLift = inflateSmall(groups.map((g) => g.total), outer, MIN_SIDE + GROUP_LABEL_H + 8);
    const groupRects = squarify(groupLift.values, outer);
    let inflated = groupLift.inflated;
    const map = svg('svg', {
      class: 'tm',
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      role: 'group',
      'aria-label': `종목 지도${category === 'all' ? '' : `(${categoryName})`}, ${drawn.length}개 종목. 크기는 ${label(SIZES, size)}, 색은 ${label(COLORS, color)}`,
    });
    groups.forEach((group, gi) => {
      const r = groupRects[gi];
      const node = svg('g', { class: 'tm-group' });
      const withLabel = r.h >= GROUP_LABEL_H + MIN_SIDE && r.w >= 48;
      const inner = withLabel ? { x: r.x, y: r.y + GROUP_LABEL_H, w: r.w, h: r.h - GROUP_LABEL_H } : r;
      if (withLabel) {
        const text = fitName(`${group.name} ${group.items.length}`, r.w - 8, 11);
        if (text) node.appendChild(svg('text', { x: r.x + 4, y: r.y + 13, class: 'tm-group-label', 'font-size': 11 }, text));
      }
      const lift = inflateSmall(group.items.map((item) => sizeOf(item, size)), inner, MIN_SIDE);
      inflated = inflated || lift.inflated;
      const cells = squarify(lift.values, inner);
      group.items.forEach((item, i) => node.appendChild(cellNode(item, cells[i])));
      map.appendChild(node);
    });
    frame.replaceChildren(map);
    inflatedNote.hidden = !inflated;
  }

  draw();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => {
      if (!frame.isConnected) {
        observer.disconnect();
        return;
      }
      draw();
    });
    observer.observe(frame);
  }
}
