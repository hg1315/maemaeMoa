// 배당·이자(#/dividends, 계약 F24·F33·F34): 기간(전체/연도별/월별)과 이동 줄, 종류(전체/배당금/이자), 보기(지도/목록),
// 합계, 연도별·월별 나눠 보기.
// 주소: #/dividends?period=y&year=YYYY | period=m&month=YYYY-MM, kind=dividend|interest, view=map|list,
// instrument=이름(목록), order=asc.
// 옛 period=year·lastyear는 올해·지난해 연도별로 연다. 보기와 순서는 이 기기에 따로 기억한다.
// 배당금 API가 없는 옛 서버면 안내만 보인다. 종류를 모르는 옛 서버면 종류 전환을 숨기고 배당금만 보인다.
// 배당금 지도는 종목 지도의 이익(빨강) 단계(0.20.1 제보 16), 이자는 따뜻한 회갈색 계열이다.
// 이자 지도는 계좌×해마다 칸 하나, 해마다 다른 색이다(0.20.1 제보 20).

import { h } from './dom.js';
import { api } from './api.js';
import { svg } from './charts.js';
import { formatCount, formatWon, groupDigits, isNum } from './format.js';
import { formatMonth, todayYmd } from './dates.js';
import { icon } from './icons.js';
import { DIVIDENDS_UNSUPPORTED, KINDS, KIND_TEXT, dividendPager, incomeNode, isDividendsUnsupported, kindOf, summaryKnowsKind } from './dividends.js';
import { recordButton, recordHint } from './components.js';
import { dataTable } from './table.js';
import { inflateSmall, squarify } from './treemap.js';
import { fitName, fitsWhole, textWidth } from './view-map.js';
import { currentMonth, currentYear, formatYear, monthRange, pastMonth, pastYear, periodStepper, yearRange } from './period-step.js';

const PERIOD_OPTIONS = [
  ['', '전체'],
  ['y', '연도별'],
  ['m', '월별'],
];
const VIEWS = [
  ['map', '지도'],
  ['list', '목록'],
];
const VIEW_KEYS = VIEWS.map(([key]) => key);
const VIEW_KEY = 'moa-dividends-view';
const ORDERS = ['desc', 'asc'];
const ORDER_TEXT = { desc: '최신순', asc: '오래된순' };
const ORDER_KEY = 'moa-dividends-order';
const SUMMARY_UNSUPPORTED = '이 서버는 아직 배당금 지도와 나눠 보기를 지원하지 않아 목록만 보입니다. 서버를 0.19.0 이상으로 올리면 쓸 수 있습니다.';
// 지도 색 단계: 가장 큰 종목 대비 25·50·75%. 손익이 아니므로 한 가지 중립 색의 진하기만 바꾼다.
const DIV_STEPS = [0.25, 0.5, 0.75];
const MIN_SIDE = 24;
// 이자 지도의 해 색(파랑) 단계 수. 지도에 나온 해를 최근 해부터 가장 진한 단계로 놓고, 더 옛 해는 가장 옅은 단계(0.20.2 제보 23).
const YEAR_COLORS = 6;
const GAP = 1;

function remembered(key, allowed) {
  try {
    const value = localStorage.getItem(key);
    return allowed.includes(value) ? value : null;
  } catch {
    return null;
  }
}

function remember(key, allowed, value) {
  if (!allowed.includes(value)) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장소를 못 써도 주소의 값으로 그대로 동작한다.
  }
}

/**
 * 배당금 주소. period: ''|'y'|'m'(year·month와 함께). kind: 'dividend'|'interest'(전체면 뺀다).
 * view는 준 때만, order는 오래된순일 때만 싣는다. instrument는 목록에서만 쓴다.
 */
export function dividendsHash({ period, year, month, kind, view, instrument, order } = {}) {
  const p = new URLSearchParams();
  if (period === 'y' && year) {
    p.set('period', 'y');
    p.set('year', year);
  } else if (period === 'm' && month) {
    p.set('period', 'm');
    p.set('month', month);
  }
  if (KINDS.includes(kind)) p.set('kind', kind);
  if (VIEW_KEYS.includes(view)) p.set('view', view);
  if (instrument && view !== 'map') p.set('instrument', instrument);
  if (order === 'asc') p.set('order', 'asc');
  const s = p.toString();
  return s ? `#/dividends?${s}` : '#/dividends';
}

/** 주소의 기간 → {key, year, month, fixed}. 틀리거나 미래면 올해·이번 달로 고친다(fixed). */
function readPeriod(params, today) {
  const asked = params.get('period');
  if (asked === 'y') {
    const year = pastYear(params.get('year'), today);
    return { key: 'y', year: year || currentYear(today), fixed: !year };
  }
  if (asked === 'm') {
    const month = pastMonth(params.get('month'), today);
    return { key: 'm', month: month || currentMonth(today), fixed: !month };
  }
  if (asked === 'year') return { key: 'y', year: currentYear(today), fixed: true };
  if (asked === 'lastyear') return { key: 'y', year: String(Number(currentYear(today)) - 1).padStart(4, '0'), fixed: true };
  return { key: '', fixed: asked !== null };
}

function rangeOf(per) {
  if (per.key === 'y') return yearRange(per.year);
  if (per.key === 'm') return monthRange(per.month);
  return {};
}

function periodText(per) {
  if (per.key === 'y') return formatYear(per.year);
  if (per.key === 'm') return formatMonth(per.month);
  return '전체';
}

function num(n) {
  return isNum(n) ? n : null;
}

function cleanSummary(res) {
  const list = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : []);
  return {
    total_amount: num(res && res.total_amount),
    count: isNum(res && res.count) ? res.count : 0,
    knowsKind: summaryKnowsKind(res),
    dividend_amount: num(res && res.dividend_amount),
    interest_amount: num(res && res.interest_amount),
    by_instrument: list(res && res.by_instrument).filter((row) => typeof row.instrument === 'string' && row.instrument),
    by_month: list(res && res.by_month).filter((row) => typeof row.month === 'string'),
    by_year: list(res && res.by_year).filter((row) => typeof row.year === 'string'),
  };
}

/** 나눠 보기 한 줄: 합계와 배당금·이자(없으면 0). */
function splitRow(found) {
  const amount = found && isNum(found.amount) ? found.amount : 0;
  const dividend = found && isNum(found.dividend_amount) ? found.dividend_amount : found && !isNum(found.interest_amount) ? amount : 0;
  const interest = found && isNum(found.interest_amount) ? found.interest_amount : 0;
  return { amount, dividend, interest, count: found && isNum(found.count) ? found.count : 0 };
}

// ---------- 나눠 보기 ----------

/** 연도별의 월별 막대(1~12월, 기록 없는 달은 0). stacked: 배당금 위에 이자를 쌓는다(F34). */
function monthBars(year, rows, { stacked = false, what = '배당금' } = {}) {
  const W = 320;
  const H = 150;
  const padX = 6;
  const top = 8;
  const bottom = 22;
  const plotH = H - top - bottom;
  const slot = (W - padX * 2) / 12;
  const barW = Math.max(4, slot * 0.56);
  const max = Math.max(0, ...rows.map((r) => r.amount || 0));
  const root = svg('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `${formatYear(year)} 월별 ${what} 막대 그래프${stacked ? '(배당금 위에 이자를 쌓음)' : ''}. 같은 값을 아래 표로 볼 수 있습니다.`,
    focusable: 'false',
  });
  root.append(
    svg('line', { class: 'chart-grid', x1: padX, x2: W - padX, y1: top, y2: top }),
    svg('line', { class: 'chart-axis', x1: padX, x2: W - padX, y1: top + plotH, y2: top + plotH }),
  );
  const bar = (cls, x, y, hgt, label) =>
    svg(
      'rect',
      { class: cls, x: x.toFixed(2), y: y.toFixed(2), width: barW.toFixed(2), height: hgt.toFixed(2), rx: 1.5 },
      svg('title', null, label),
    );
  rows.forEach((r, i) => {
    const cx = padX + slot * (i + 0.5);
    const x = cx - barW / 2;
    if (max > 0 && r.amount > 0) {
      const total = Math.max(1.5, (r.amount / max) * plotH);
      const base = top + plotH;
      if (stacked && r.interest > 0) {
        // 이자가 있으면 배당금(아래)과 이자(위)로 나눈다. 아주 작은 쪽도 보이게 1px은 남긴다.
        const intH = r.dividend > 0 ? Math.min(total - 1, Math.max(1, (r.interest / r.amount) * total)) : total;
        const divH = total - intH;
        const tip = `${i + 1}월 합계 ${formatWon(r.amount)} (배당금 ${formatWon(r.dividend)} · 이자 ${formatWon(r.interest)})`;
        if (divH > 0) root.append(bar('bar-div', x, base - divH, divH, tip));
        root.append(bar('bar-int', x, base - total, intH, tip));
      } else {
        root.append(bar(what === '이자' ? 'bar-int' : 'bar-div', x, base - total, total, `${i + 1}월 ${formatWon(r.amount)}`));
      }
    }
    root.append(svg('text', { class: 'chart-label', x: cx.toFixed(2), y: H - 7, 'text-anchor': 'middle' }, `${i + 1}`));
  });
  return h(
    'div',
    { class: 'chart' },
    root,
    stacked ? kindLegend() : null,
    h('p', { class: 'hint' }, max > 0 ? `가장 높은 막대 ${formatWon(max)}. 아래 숫자는 달입니다.` : `이 해에는 받은 ${what}${what === '이자' ? '가' : '이'} 없습니다.`),
  );
}

/** 배당금 / 이자 범례(지도와 막대 공용). */
function kindLegend() {
  const item = (cls, text) => h('span', { class: 'map-legend-item' }, h('span', { class: `tm-swatch ${cls}`, 'aria-hidden': 'true' }), text);
  return h('p', { class: 'hint map-legend-text kind-legend' }, item('tm-div-4', '배당금'), item('tm-int-4', '이자'));
}

/** 나눠 보기 표의 금액 열. split이면 배당금·이자·합계, 아니면 금액 하나. */
function amountColumns(split) {
  if (!split) return [{ label: '금액', cls: 'num', cell: (r) => incomeNode(r.amount) }];
  return [
    { label: '배당금', cls: 'num', cell: (r) => incomeNode(r.dividend) },
    { label: '이자', cls: 'num', cell: (r) => incomeNode(r.interest) },
    { label: '합계', cls: 'num', cell: (r) => incomeNode(r.amount) },
  ];
}

function breakdownNode(per, summary, today, hashOf, kind) {
  if (!summary || summary.count === 0) return null;
  // 전체(배당금+이자)이고 서버가 종류를 알 때만 나눠 보인다.
  const split = summary.knowsKind && !kind;
  const what = kind === 'interest' ? '이자' : split ? '배당금·이자' : '배당금';
  if (per.key === '') {
    const rows = summary.by_year.map((r) => ({ year: r.year, ...splitRow(r) }));
    if (!rows.length) return null;
    return h(
      'section',
      { class: 'card dash-section dividend-breakdown' },
      h('h2', { class: 'section-title' }, '연도별 합계'),
      dataTable({
        caption: `연도별 ${what} 합계`,
        columns: [
          { label: '해', cell: (r) => (pastYear(r.year, today) ? h('a', { href: hashOf({ period: 'y', year: r.year }) }, formatYear(r.year)) : formatYear(r.year)) },
          ...amountColumns(split),
          { label: '건수', cls: 'num', cell: (r) => formatCount(r.count) },
        ],
        rows,
      }),
    );
  }
  if (per.key === 'y') {
    const byMonth = new Map(summary.by_month.map((r) => [r.month, r]));
    const rows = Array.from({ length: 12 }, (_, i) => {
      const month = `${per.year}-${String(i + 1).padStart(2, '0')}`;
      return { month, ...splitRow(byMonth.get(month)) };
    });
    return h(
      'section',
      { class: 'card dash-section dividend-breakdown' },
      h('h2', { class: 'section-title' }, '월별 합계'),
      monthBars(per.year, rows, { stacked: split, what }),
      h(
        'details',
        { class: 'map-table' },
        h('summary', { class: 'map-table-summary' }, '표로 보기 (12개월)'),
        dataTable({
          caption: `${formatYear(per.year)} 월별 ${what} 합계`,
          columns: [
            {
              label: '달',
              cell: (r) => (pastMonth(r.month, today) ? h('a', { href: hashOf({ period: 'm', month: r.month }) }, formatMonth(r.month)) : formatMonth(r.month)),
            },
            ...amountColumns(split),
            { label: '건수', cls: 'num', cell: (r) => formatCount(r.count) },
          ],
          rows,
        }),
      ),
    );
  }
  return null;
}

// ---------- 지도 ----------

function stepClass(amount, max, kind) {
  const ratio = max > 0 ? amount / max : 1;
  const index = DIV_STEPS.findIndex((edge) => ratio < edge);
  return `tm-${kind === 'interest' ? 'int' : 'div'}-${index === -1 ? 4 : index + 1}`;
}

/** 칸·표에 쓰는 이름. 해로 나눈 이자 칸이면 '계좌 2026년'. */
function shownName(r) {
  return r.year ? `${r.instrument} ${formatYear(r.year)}` : r.instrument;
}

/** 해 → 색 반: 최근 해가 tm-yr-0(가장 진함). years: 지도에 나온 해(최근 해부터). */
function yearColor(year, years) {
  return `tm-yr-${Math.min(YEAR_COLORS - 1, Math.max(0, years.indexOf(year)))}`;
}

/** 이자 지도의 해 범례(최근 해부터). */
function yearLegend(years) {
  const item = (year) => h('span', { class: 'map-legend-item' }, h('span', { class: `tm-swatch ${yearColor(year, years)}`, 'aria-hidden': 'true' }), formatYear(year));
  return h('p', { class: 'hint map-legend-text kind-legend year-legend' }, years.map(item));
}

/**
 * 이자 지도를 계좌×해로 나눈 줄(0.20.1 제보 20). 연도별·월별은 그 해 하나, 전체는 해마다 합계를 따로 읽는다.
 * 읽지 못하면 null(나누지 않은 지도를 그대로 그린다).
 */
async function interestByYear(summary, per, kind) {
  if (kind !== 'interest' || !summary.knowsKind) return null;
  const tag = (rows, year) => rows.filter((r) => isNum(r.amount)).map((r) => ({ ...r, kind: 'interest', year }));
  if (per.key === 'y') return tag(summary.by_instrument, per.year);
  if (per.key === 'm') return tag(summary.by_instrument, per.month.slice(0, 4));
  const years = summary.by_year.map((r) => r.year).filter((y) => /^\d{4}$/.test(y));
  if (years.length <= 1) return years.length ? tag(summary.by_instrument, years[0]) : null;
  try {
    const parts = await Promise.all(years.map((year) => api.dividendSummary({ ...yearRange(year), kind: 'interest' })));
    const rows = parts.flatMap((res, i) => tag(cleanSummary(res).by_instrument, years[i]));
    return rows.sort((a, b) => b.amount - a.amount || (a.instrument < b.instrument ? -1 : a.instrument > b.instrument ? 1 : 0) || (a.year < b.year ? 1 : -1));
  } catch {
    return null;
  }
}

/** 지도·표의 이름 칸: 이자면 이름 옆에 `이자` 꼬리표. */
function nameCell(r, href) {
  return h(
    'a',
    { href },
    shownName(r),
    kindOf(r) === 'interest' ? h('span', { class: 'badge badge-int kind-tag' }, '이자') : null,
  );
}

function mapNode(summary, per, hashOf, kind, yearRows = null) {
  const items = yearRows || summary.by_instrument;
  const drawn = items.filter((item) => isNum(item.amount) && item.amount > 0);
  const years = yearRows ? [...new Set(drawn.map((item) => item.year))].sort().reverse() : [];
  // 종류를 아는 서버면 눌렀을 때 그 종류·그 이름으로 거른 목록으로 간다. 해로 나눈 칸은 그 해 목록으로 간다.
  const listHash = (item) =>
    hashOf({
      view: 'list',
      instrument: item.instrument,
      kind: summary.knowsKind ? kindOf(item) : undefined,
      ...(item.year && per.key === '' ? { period: 'y', year: item.year } : {}),
    });
  const hasInterest = summary.knowsKind && items.some((item) => kindOf(item) === 'interest');
  const what = kind === 'interest' ? '이자' : hasInterest ? '배당금·이자' : '배당금';
  const unit = kind === 'interest' ? '계좌' : hasInterest ? '항목' : '종목';
  const frame = h('div', { class: 'map-frame' });
  const inflatedNote = h('p', { class: 'hint', hidden: true }, '작은 칸은 보이도록 키웠습니다. 칸 넓이가 금액과 정확히 비례하지는 않습니다.');
  const card = h(
    'section',
    { class: 'card map-card dividend-map' },
    frame,
    !kind && hasInterest ? kindLegend() : null,
    years.length ? yearLegend(years) : null,
    h(
      'p',
      { class: 'hint map-note' },
      yearRows
        ? '칸 크기는 받은 이자이고, 최근 해일수록 진한 파랑입니다. 칸을 누르면 그 해 그 계좌의 이자 목록으로 갑니다.'
        : `칸 크기는 받은 ${what}이고, 금액이 클수록 진합니다. 칸을 누르면 그 ${kind === 'interest' ? '계좌의 이자' : hasInterest ? '종목·계좌의' : '종목의 배당금'} 목록으로 갑니다.`,
    ),
    inflatedNote,
  );
  const table = h(
    'details',
    { class: 'card map-table' },
    h('summary', { class: 'map-table-summary' }, `표로 보기 (${groupDigits(items.length)}개 ${yearRows ? '계좌·해' : unit})`),
    dataTable({
      caption: `${unit}별 ${what}, ${periodText(per)}`,
      columns: [
        { label: yearRows ? '계좌·해' : kind === 'interest' ? '계좌' : hasInterest ? '종목·계좌' : '종목', cell: (r) => nameCell(r, listHash(r)) },
        { label: '금액', cls: 'num', cell: (r) => incomeNode(num(r.amount)) },
        { label: '건수', cls: 'num', cell: (r) => formatCount(num(r.count)) },
      ],
      rows: items,
    }),
  );
  if (!drawn.length) {
    frame.append(h('p', { class: 'empty' }, `금액이 있는 ${what} 기록이 없어 지도를 그릴 수 없습니다.`));
    return [card, table];
  }
  const max = Math.max(...drawn.map((item) => item.amount));

  function cellNode(item, c) {
    const x = c.x + GAP;
    const y = c.y + GAP;
    const w = Math.max(0, c.w - GAP * 2);
    const hgt = Math.max(0, c.h - GAP * 2);
    const amountText = formatWon(item.amount);
    const interest = summary.knowsKind && kindOf(item) === 'interest';
    const cell = svg('a', {
      href: listHash(item),
      class: `tm-cell ${item.year ? yearColor(item.year, years) : stepClass(item.amount, max, interest ? 'interest' : 'dividend')}`,
      'aria-label': `${shownName(item)}${interest ? ' 이자' : ''}, ${amountText}, ${formatCount(num(item.count))}`,
    });
    cell.appendChild(svg('rect', { x, y, width: w, height: hgt, rx: 4 }));
    const big = w >= 120 && hgt >= 64;
    const nameSize = big ? 15 : 12;
    const valueSize = big ? 14 : 11;
    const pad = big ? 8 : 5;
    // 이자 칸은 이름 옆에 작은 `이자` 꼬리표. 자리가 모자라면 꼬리표를 빼고(색·범례·읽기 이름으로 구분) 이름을 살린다.
    const tag = ' 이자';
    const tagSize = Math.max(10, nameSize - 3);
    const tagW = interest ? textWidth(tag, tagSize) : 0;
    const name = shownName(item);
    let nameText = fitName(name, w - pad * 2 - tagW, nameSize);
    const withTag = interest && nameText === name;
    if (interest && !withTag) nameText = fitName(name, w - pad * 2, nameSize);
    const nameNode = (ny) =>
      svg(
        'text',
        { x: x + pad, y: ny, class: 'tm-name', 'font-size': nameSize },
        nameText,
        withTag ? svg('tspan', { class: 'tm-tag', 'font-size': tagSize }, tag) : null,
      );
    if (nameText && hgt >= nameSize + valueSize + pad * 2 + 3) {
      cell.appendChild(nameNode(y + pad + nameSize * 0.9));
      if (fitsWhole(amountText, w - pad * 2, valueSize)) {
        cell.appendChild(svg('text', { x: x + pad, y: y + pad + nameSize + valueSize + 2, class: 'tm-value', 'font-size': valueSize }, amountText));
      }
    } else if (nameText && hgt >= nameSize + pad * 1.5) {
      cell.appendChild(nameNode(y + hgt / 2 + nameSize * 0.35));
    }
    return cell;
  }

  let lastWidth = 0;
  function draw() {
    const width = Math.floor(frame.clientWidth);
    if (!width || width === lastWidth) return;
    lastWidth = width;
    const height = Math.round(Math.min(480, Math.max(220, width * (width < 600 ? 0.9 : 0.5))));
    const rect = { x: 0, y: 0, w: width, h: height };
    const lift = inflateSmall(drawn.map((item) => item.amount), rect, MIN_SIDE);
    const cells = squarify(lift.values, rect);
    const map = svg('svg', {
      class: 'tm',
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      role: 'group',
      'aria-label': `${what} 지도, ${drawn.length}개 ${unit}. 크기는 받은 금액`,
    });
    drawn.forEach((item, i) => map.appendChild(cellNode(item, cells[i])));
    frame.replaceChildren(map);
    inflatedNote.hidden = !lift.inflated;
  }

  // 화면에 붙은 뒤 폭을 재어 그린다.
  requestAnimationFrame(draw);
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
  return [card, table];
}

// ---------- 화면 ----------

function emptyNode(per, kind, knowsKind) {
  const what = kind === 'interest' ? '이자' : kind === 'dividend' || !knowsKind ? '배당금' : '배당금이나 이자';
  return h(
    'div',
    { class: 'empty' },
    h('p', { class: 'empty-title' }, per.key ? `${periodText(per)}에 받은 ${what} 기록이 없습니다.` : `받은 ${what}${what.endsWith('이자') ? '를' : '을'} 기록해 보세요`),
    h('p', null, recordHint(knowsKind ? '에서 배당금·이자 입력을 고르세요.' : '에서 배당금 입력을 고르세요.')),
    h('div', { class: 'empty-actions' }, recordButton()),
  );
}

export async function renderDividends(container, route, ctx) {
  const params = route.params;
  const today = todayYmd();
  const per = readPeriod(params, today);
  const askedView = VIEW_KEYS.includes(params.get('view')) ? params.get('view') : null;
  const view = askedView || remembered(VIEW_KEY, VIEW_KEYS) || 'map';
  const askedInstrument = (params.get('instrument') || '').trim();
  const instrument = view === 'list' && askedInstrument ? askedInstrument : null;
  const askedOrder = ORDERS.includes(params.get('order')) ? params.get('order') : null;
  const order = askedOrder || remembered(ORDER_KEY, ORDERS) || 'desc';
  if (askedOrder) remember(ORDER_KEY, ORDERS, askedOrder);
  // 종류(F34): 주소에만 둔다(기본 전체). 종류를 모르는 옛 서버면 아래에서 전체로 되돌린다.
  let kind = KINDS.includes(params.get('kind')) ? params.get('kind') : '';

  const state = { period: per.key, year: per.year, month: per.month, kind: kind || undefined, view: askedView || undefined, instrument: instrument || undefined, order };
  const hashOf = (over) => dividendsHash({ ...state, ...over });
  if ((per.fixed || (!askedOrder && order !== 'desc')) && ctx.replaceRoute) ctx.replaceRoute(hashOf({}));

  function apply(over) {
    ctx.replaceRoute(hashOf(over));
    ctx.reload();
  }

  const range = rangeOf(per);
  const label = periodText(per);

  // ----- 기간 -----
  const periodNav = h(
    'div',
    { class: 'period-nav' },
    h(
      'div',
      { class: 'segmented segmented-fill seg-3', role: 'group', 'aria-label': '기간' },
      PERIOD_OPTIONS.map(([key, text]) =>
        h(
          'button',
          {
            type: 'button',
            class: 'seg-btn',
            'aria-pressed': String(key === per.key),
            onclick: () => {
              if (key === per.key) return;
              apply({ period: key, year: currentYear(today), month: currentMonth(today) });
            },
          },
          text,
        ),
      ),
    ),
    per.key
      ? periodStepper({
          unit: per.key === 'm' ? 'month' : 'year',
          value: per.key === 'm' ? per.month : per.year,
          today,
          onGo: (value) => apply(per.key === 'm' ? { month: value } : { year: value }),
        })
      : null,
  );

  // ----- 종류(F34) -----
  // 서버가 종류를 아는지는 합계를 읽은 뒤에 안다. 그때까지 숨겨 둔다.
  const kindNav = h(
    'nav',
    { class: 'segmented segmented-fill seg-3 kind-nav', 'aria-label': '종류', hidden: true },
    [['', '전체'], ...KINDS.map((key) => [key, KIND_TEXT[key]])].map(([key, text]) =>
      h(
        'a',
        {
          class: 'seg-btn',
          href: hashOf({ kind: key || undefined, instrument: undefined }),
          'aria-current': key === kind ? 'page' : null,
        },
        text,
      ),
    ),
  );

  // ----- 보기 -----
  const viewNav = h(
    'nav',
    { class: 'segmented segmented-fill seg-2 map-switch', 'aria-label': '지도·목록 보기' },
    VIEWS.map(([key, text]) =>
      h(
        'a',
        {
          class: 'seg-btn',
          href: hashOf({ view: key, instrument: undefined }),
          'aria-current': key === view ? 'page' : null,
          onclick: () => remember(VIEW_KEY, VIEW_KEYS, key),
        },
        text,
      ),
    ),
  );

  // ----- 합계 -----
  const heroAmount = h('p', { class: 'summary-hero num' }, '…');
  const heroCount = h('p', { class: 'hint', role: 'status' });
  const summaryLabel = h('p', { class: 'summary-label' }, `받은 ${kind === 'interest' ? '이자' : '배당금'} · ${label}`);
  const summaryCard = h('section', { class: 'card summary dividend-summary', 'aria-label': '받은 돈 합계' }, summaryLabel, heroAmount, heroCount);
  const breakdownBox = h('div', { class: 'dividend-breakdown-box' });
  const notice = h('p', { class: 'notice notice-soft', role: 'status', hidden: true });
  const unsupported = h('p', { class: 'notice', role: 'status', hidden: true }, DIVIDENDS_UNSUPPORTED);
  const footHint = h('p', { class: 'hint' }, '배당금과 이자는 실현손익·매수·매도 합계에 더하지 않습니다.');
  const content = h('div', { class: 'dividend-content' }, h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));

  container.replaceChildren(
    h(
      'section',
      { class: 'view dividends-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '배당·이자'),
      ),
      unsupported,
      periodNav,
      kindNav,
      viewNav,
      summaryCard,
      breakdownBox,
      footHint,
      notice,
      content,
    ),
  );

  function showUnsupported() {
    unsupported.hidden = false;
    for (const el of [periodNav, kindNav, viewNav, summaryCard, breakdownBox, notice, content]) el.hidden = true;
  }

  let summary = null;
  let summaryMissing = false;

  /** 종류를 모르는 옛 서버: 전환을 숨기고 지금처럼 배당금만 보인다. 주소의 kind도 뺀다. */
  function dropKind() {
    kindNav.hidden = true;
    footHint.textContent = '배당금은 실현손익·매수·매도 합계에 더하지 않습니다.';
    if (!kind) return;
    kind = '';
    state.kind = undefined;
    summaryLabel.textContent = `받은 배당금 · ${label}`;
    if (ctx.replaceRoute) ctx.replaceRoute(hashOf({}));
  }

  async function loadSummary() {
    try {
      summary = cleanSummary(await api.dividendSummary({ from: range.from, to: range.to, kind: kind || undefined }));
    } catch (err) {
      summary = null;
      if (isDividendsUnsupported(err)) {
        summaryMissing = true;
        dropKind();
        return null;
      }
      return err;
    }
    if (summary.knowsKind) kindNav.hidden = false;
    else dropKind();
    if (summary.knowsKind && !kind) summaryLabel.textContent = `받은 배당금·이자 · ${label}`;
    heroAmount.replaceChildren(incomeNode(summary.total_amount));
    // 전체일 때는 배당금과 이자를 나눠 함께 적는다(F34).
    const parts = [`${groupDigits(summary.count)}건`];
    if (summary.knowsKind && !kind && summary.count > 0) {
      parts.push(' · 배당금 ', incomeNode(summary.dividend_amount ?? 0), ' · 이자 ', incomeNode(summary.interest_amount ?? 0));
    }
    heroCount.replaceChildren(...parts);
    breakdownBox.replaceChildren(...[breakdownNode(per, summary, today, hashOf, kind)].filter(Boolean));
    return null;
  }

  const summaryError = await loadSummary();

  // ----- 목록 -----
  function renderList() {
    const nextOrder = order === 'asc' ? 'desc' : 'asc';
    const orderBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-small order-toggle',
        'aria-label': `순서: ${ORDER_TEXT[order]}. 누르면 ${ORDER_TEXT[nextOrder]}으로 바꿉니다.`,
        onclick: () => {
          remember(ORDER_KEY, ORDERS, nextOrder);
          apply({ order: nextOrder });
        },
      },
      ORDER_TEXT[order],
      h('span', { 'aria-hidden': 'true' }, order === 'asc' ? ' ↑' : ' ↓'),
    );
    const countText = h('p', { class: 'trades-count' });
    const listHead = h('div', { class: 'trades-list-head' }, countText, orderBtn);
    const knowsKind = Boolean(summary && summary.knowsKind);
    const nameWord = kind === 'interest' ? '계좌' : kind === 'dividend' || !knowsKind ? '종목' : '이름';
    const listWhat = kind === 'interest' ? '이자' : kind === 'dividend' || !knowsKind ? '배당금' : '배당금·이자';
    const filter = instrument
      ? h(
          'div',
          { class: 'chips' },
          h(
            'span',
            { class: 'chip' },
            h('span', { class: 'chip-text' }, `${nameWord}: ${instrument}`),
            h('a', { class: 'chip-remove', href: hashOf({ instrument: undefined }), 'aria-label': `${nameWord} ${instrument} 거르기 지우기` }, '×'),
          ),
        )
      : null;
    const listCard = h('section', { class: 'card list-card' });
    const pager = dividendPager({
      query: { ...range, kind: kind || undefined, instrument: instrument || undefined, order: order === 'asc' ? 'asc' : undefined },
      pageSize: 100,
      // 이자만 볼 때는 달로 묶는다(0.20.2 제보 21). 배당금·전체는 날짜로.
      groupByDate: kind !== 'interest',
      groupByMonth: kind === 'interest',
      rowOpts: instrument ? { showInstrument: false } : {},
      renderEmpty: () =>
        instrument
          ? h(
              'div',
              { class: 'empty' },
              h('p', { class: 'empty-title' }, `${per.key ? `${label}에 ` : ''}${instrument} ${listWhat} 기록이 없습니다.`),
              h('div', { class: 'empty-actions' }, h('a', { class: 'btn', href: hashOf({ instrument: undefined }) }, `모든 ${nameWord} 보기`)),
            )
          : emptyNode(per, kind, knowsKind),
      onFirst: (res) => {
        const total = typeof res.total === 'number' ? res.total : null;
        countText.textContent = total === null ? '' : `${listWhat} ${groupDigits(total)}건`;
        // 요약 API가 없는 서버면 목록 응답으로 합계를 채운다(거르지 않았을 때만).
        if (!summary && !instrument) {
          heroAmount.replaceChildren(incomeNode(num(res.total_amount)));
          heroCount.textContent = total === null ? '' : `${groupDigits(total)}건`;
        }
      },
      onChange: () => loadSummary(),
      onError: (err) => {
        if (!isDividendsUnsupported(err)) {
          if (!summary) heroAmount.replaceChildren(incomeNode(null));
          return false;
        }
        showUnsupported();
        return true;
      },
    });
    listCard.append(pager.el);
    content.replaceChildren(...[filter, listHead, listCard].filter(Boolean));
    if (ctx.setRefresher) ctx.setRefresher(() => pager.refresh());
    return pager.load();
  }

  if (summaryError) {
    heroAmount.replaceChildren(incomeNode(null));
    heroCount.textContent = '';
    if (view === 'map') {
      content.replaceChildren(
        h('p', { class: 'list-status', role: 'alert' }, `배당금·이자를 불러오지 못했습니다. ${summaryError.message}`),
        h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
      );
      return;
    }
  }
  if (summaryMissing) {
    notice.textContent = SUMMARY_UNSUPPORTED;
    notice.hidden = false;
    viewNav.hidden = true;
    await renderList();
    return;
  }
  if (view === 'list') {
    await renderList();
    return;
  }
  // 지도
  if (ctx.setRefresher) ctx.setRefresher(null);
  if (!summary || summary.count === 0) {
    content.replaceChildren(emptyNode(per, kind, summary ? summary.knowsKind : false));
    return;
  }
  content.replaceChildren(...mapNode(summary, per, hashOf, kind, await interestByYear(summary, per, kind)));
}
