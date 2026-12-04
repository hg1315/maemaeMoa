// 배당금(#/dividends, 계약 F24·F33): 기간(전체/연도별/월별)과 이동 줄, 보기(지도/목록), 합계, 연도별·월별 나눠 보기.
// 주소: #/dividends?period=y&year=YYYY | period=m&month=YYYY-MM, view=map|list, instrument=이름(목록), order=asc.
// 옛 period=year·lastyear는 올해·지난해 연도별로 연다. 보기와 순서는 이 기기에 따로 기억한다.
// 배당금 API가 없는 옛 서버면 안내만 보인다. 금액은 손익이 아니므로 빨강·파랑을 쓰지 않는다(지도도 중립 색 한 가지).

import { h } from './dom.js';
import { api } from './api.js';
import { svg } from './charts.js';
import { formatCount, formatWon, groupDigits, isNum } from './format.js';
import { formatMonth, todayYmd } from './dates.js';
import { icon } from './icons.js';
import { DIVIDENDS_UNSUPPORTED, dividendPager, isDividendsUnsupported } from './dividends.js';
import { recordButton, recordHint } from './components.js';
import { dataTable } from './table.js';
import { inflateSmall, squarify } from './treemap.js';
import { fitName, fitsWhole } from './view-map.js';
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
 * 배당금 주소. period: ''|'y'|'m'(year·month와 함께). view는 준 때만, order는 오래된순일 때만 싣는다.
 * instrument는 목록에서만 쓴다.
 */
export function dividendsHash({ period, year, month, view, instrument, order } = {}) {
  const p = new URLSearchParams();
  if (period === 'y' && year) {
    p.set('period', 'y');
    p.set('year', year);
  } else if (period === 'm' && month) {
    p.set('period', 'm');
    p.set('month', month);
  }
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
    by_instrument: list(res && res.by_instrument).filter((row) => typeof row.instrument === 'string' && row.instrument),
    by_month: list(res && res.by_month).filter((row) => typeof row.month === 'string'),
    by_year: list(res && res.by_year).filter((row) => typeof row.year === 'string'),
  };
}

// ---------- 나눠 보기 ----------

/** 연도별의 월별 막대(1~12월, 기록 없는 달은 0). */
function monthBars(year, rows) {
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
    'aria-label': `${formatYear(year)} 월별 배당금 막대 그래프. 같은 값을 아래 표로 볼 수 있습니다.`,
    focusable: 'false',
  });
  root.append(
    svg('line', { class: 'chart-grid', x1: padX, x2: W - padX, y1: top, y2: top }),
    svg('line', { class: 'chart-axis', x1: padX, x2: W - padX, y1: top + plotH, y2: top + plotH }),
  );
  rows.forEach((r, i) => {
    const cx = padX + slot * (i + 0.5);
    if (max > 0 && r.amount > 0) {
      const hgt = Math.max(1.5, (r.amount / max) * plotH);
      root.append(
        svg(
          'rect',
          { class: 'bar-div', x: (cx - barW / 2).toFixed(2), y: (top + plotH - hgt).toFixed(2), width: barW.toFixed(2), height: hgt.toFixed(2), rx: 1.5 },
          svg('title', null, `${i + 1}월 ${formatWon(r.amount)}`),
        ),
      );
    }
    root.append(svg('text', { class: 'chart-label', x: cx.toFixed(2), y: H - 7, 'text-anchor': 'middle' }, `${i + 1}`));
  });
  return h(
    'div',
    { class: 'chart' },
    root,
    h('p', { class: 'hint' }, max > 0 ? `가장 높은 막대 ${formatWon(max)}. 아래 숫자는 달입니다.` : '이 해에는 받은 배당금이 없습니다.'),
  );
}

function breakdownNode(per, summary, today, hashOf) {
  if (!summary || summary.count === 0) return null;
  if (per.key === '') {
    const rows = summary.by_year;
    if (!rows.length) return null;
    return h(
      'section',
      { class: 'card dash-section dividend-breakdown' },
      h('h2', { class: 'section-title' }, '연도별 합계'),
      dataTable({
        caption: '연도별 배당금 합계',
        columns: [
          { label: '해', cell: (r) => (pastYear(r.year, today) ? h('a', { href: hashOf({ period: 'y', year: r.year }) }, formatYear(r.year)) : formatYear(r.year)) },
          { label: '금액', cls: 'num', cell: (r) => formatWon(num(r.amount)) },
          { label: '건수', cls: 'num', cell: (r) => formatCount(num(r.count)) },
        ],
        rows,
      }),
    );
  }
  if (per.key === 'y') {
    const byMonth = new Map(summary.by_month.map((r) => [r.month, r]));
    const rows = Array.from({ length: 12 }, (_, i) => {
      const month = `${per.year}-${String(i + 1).padStart(2, '0')}`;
      const found = byMonth.get(month);
      return { month, amount: found && isNum(found.amount) ? found.amount : 0, count: found && isNum(found.count) ? found.count : 0 };
    });
    return h(
      'section',
      { class: 'card dash-section dividend-breakdown' },
      h('h2', { class: 'section-title' }, '월별 합계'),
      monthBars(per.year, rows),
      h(
        'details',
        { class: 'map-table' },
        h('summary', { class: 'map-table-summary' }, '표로 보기 (12개월)'),
        dataTable({
          caption: `${formatYear(per.year)} 월별 배당금 합계`,
          columns: [
            {
              label: '달',
              cell: (r) => (pastMonth(r.month, today) ? h('a', { href: hashOf({ period: 'm', month: r.month }) }, formatMonth(r.month)) : formatMonth(r.month)),
            },
            { label: '금액', cls: 'num', cell: (r) => formatWon(r.amount) },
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

function stepClass(amount, max) {
  const ratio = max > 0 ? amount / max : 1;
  const index = DIV_STEPS.findIndex((edge) => ratio < edge);
  return `tm-div-${index === -1 ? 4 : index + 1}`;
}

function mapNode(summary, per, hashOf) {
  const items = summary.by_instrument;
  const drawn = items.filter((item) => isNum(item.amount) && item.amount > 0);
  const listHash = (name) => hashOf({ view: 'list', instrument: name });
  const frame = h('div', { class: 'map-frame' });
  const inflatedNote = h('p', { class: 'hint', hidden: true }, '작은 종목은 보이도록 키웠습니다. 칸 넓이가 금액과 정확히 비례하지는 않습니다.');
  const card = h(
    'section',
    { class: 'card map-card dividend-map' },
    frame,
    h('p', { class: 'hint map-note' }, '칸 크기는 받은 배당금이고, 금액이 클수록 진합니다. 칸을 누르면 그 종목의 배당금 목록으로 갑니다.'),
    inflatedNote,
  );
  const table = h(
    'details',
    { class: 'card map-table' },
    h('summary', { class: 'map-table-summary' }, `표로 보기 (${groupDigits(items.length)}개 종목)`),
    dataTable({
      caption: `종목별 배당금, ${periodText(per)}`,
      columns: [
        { label: '종목', cell: (r) => h('a', { href: listHash(r.instrument) }, r.instrument) },
        { label: '금액', cls: 'num', cell: (r) => formatWon(num(r.amount)) },
        { label: '건수', cls: 'num', cell: (r) => formatCount(num(r.count)) },
      ],
      rows: items,
    }),
  );
  if (!drawn.length) {
    frame.append(h('p', { class: 'empty' }, '금액이 있는 배당금이 없어 지도를 그릴 수 없습니다.'));
    return [card, table];
  }
  const max = Math.max(...drawn.map((item) => item.amount));

  function cellNode(item, c) {
    const x = c.x + GAP;
    const y = c.y + GAP;
    const w = Math.max(0, c.w - GAP * 2);
    const hgt = Math.max(0, c.h - GAP * 2);
    const amountText = formatWon(item.amount);
    const cell = svg('a', {
      href: listHash(item.instrument),
      class: `tm-cell ${stepClass(item.amount, max)}`,
      'aria-label': `${item.instrument}, ${amountText}, ${formatCount(num(item.count))}`,
    });
    cell.appendChild(svg('rect', { x, y, width: w, height: hgt, rx: 4 }));
    const big = w >= 120 && hgt >= 64;
    const nameSize = big ? 15 : 12;
    const valueSize = big ? 14 : 11;
    const pad = big ? 8 : 5;
    const nameText = fitName(item.instrument, w - pad * 2, nameSize);
    if (nameText && hgt >= nameSize + valueSize + pad * 2 + 3) {
      cell.appendChild(svg('text', { x: x + pad, y: y + pad + nameSize * 0.9, class: 'tm-name', 'font-size': nameSize }, nameText));
      if (fitsWhole(amountText, w - pad * 2, valueSize)) {
        cell.appendChild(svg('text', { x: x + pad, y: y + pad + nameSize + valueSize + 2, class: 'tm-value', 'font-size': valueSize }, amountText));
      }
    } else if (nameText && hgt >= nameSize + pad * 1.5) {
      cell.appendChild(svg('text', { x: x + pad, y: y + hgt / 2 + nameSize * 0.35, class: 'tm-name', 'font-size': nameSize }, nameText));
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
      'aria-label': `배당금 지도, ${drawn.length}개 종목. 크기는 받은 배당금`,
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

function emptyNode(per) {
  return h(
    'div',
    { class: 'empty' },
    h('p', { class: 'empty-title' }, per.key ? `${periodText(per)}에 받은 배당금 기록이 없습니다.` : '받은 배당금을 기록해 보세요'),
    h('p', null, recordHint('에서 배당금 입력을 고르세요.')),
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

  const state = { period: per.key, year: per.year, month: per.month, view: askedView || undefined, instrument: instrument || undefined, order };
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

  // ----- 보기 -----
  const viewNav = h(
    'nav',
    { class: 'segmented segmented-fill seg-2 map-switch', 'aria-label': '배당금 보기' },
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
  const summaryCard = h(
    'section',
    { class: 'card summary dividend-summary', 'aria-label': '배당금 합계' },
    h('p', { class: 'summary-label' }, `받은 배당금 · ${label}`),
    heroAmount,
    heroCount,
  );
  const breakdownBox = h('div', { class: 'dividend-breakdown-box' });
  const notice = h('p', { class: 'notice notice-soft', role: 'status', hidden: true });
  const unsupported = h('p', { class: 'notice', role: 'status', hidden: true }, DIVIDENDS_UNSUPPORTED);
  const content = h('div', { class: 'dividend-content' }, h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));

  container.replaceChildren(
    h(
      'section',
      { class: 'view dividends-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '배당금'),
      ),
      unsupported,
      periodNav,
      viewNav,
      summaryCard,
      breakdownBox,
      h('p', { class: 'hint' }, '배당금은 실현손익·매수·매도 합계에 더하지 않습니다.'),
      notice,
      content,
    ),
  );

  function showUnsupported() {
    unsupported.hidden = false;
    for (const el of [periodNav, viewNav, summaryCard, breakdownBox, notice, content]) el.hidden = true;
  }

  let summary = null;
  let summaryMissing = false;

  async function loadSummary() {
    try {
      summary = cleanSummary(await api.dividendSummary({ from: range.from, to: range.to }));
    } catch (err) {
      summary = null;
      if (isDividendsUnsupported(err)) {
        summaryMissing = true;
        return null;
      }
      return err;
    }
    heroAmount.textContent = formatWon(summary.total_amount);
    heroCount.textContent = `${groupDigits(summary.count)}건`;
    breakdownBox.replaceChildren(...[breakdownNode(per, summary, today, hashOf)].filter(Boolean));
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
    const filter = instrument
      ? h(
          'div',
          { class: 'chips' },
          h(
            'span',
            { class: 'chip' },
            h('span', { class: 'chip-text' }, `종목: ${instrument}`),
            h('a', { class: 'chip-remove', href: hashOf({ instrument: undefined }), 'aria-label': `종목 ${instrument} 거르기 지우기` }, '×'),
          ),
        )
      : null;
    const listCard = h('section', { class: 'card list-card' });
    const pager = dividendPager({
      query: { ...range, instrument: instrument || undefined, order: order === 'asc' ? 'asc' : undefined },
      pageSize: 100,
      groupByDate: true,
      rowOpts: instrument ? { showInstrument: false } : {},
      renderEmpty: () =>
        instrument
          ? h(
              'div',
              { class: 'empty' },
              h('p', { class: 'empty-title' }, `${per.key ? `${label}에 ` : ''}${instrument} 배당금 기록이 없습니다.`),
              h('div', { class: 'empty-actions' }, h('a', { class: 'btn', href: hashOf({ instrument: undefined }) }, '모든 종목 보기')),
            )
          : emptyNode(per),
      onFirst: (res) => {
        const total = typeof res.total === 'number' ? res.total : null;
        countText.textContent = total === null ? '' : `배당금 ${groupDigits(total)}건`;
        // 요약 API가 없는 서버면 목록 응답으로 합계를 채운다(거르지 않았을 때만).
        if (!summary && !instrument) {
          heroAmount.textContent = formatWon(num(res.total_amount));
          heroCount.textContent = total === null ? '' : `${groupDigits(total)}건`;
        }
      },
      onChange: () => loadSummary(),
      onError: (err) => {
        if (!isDividendsUnsupported(err)) {
          if (!summary) heroAmount.textContent = formatWon(null);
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
    heroAmount.textContent = formatWon(null);
    heroCount.textContent = '';
    if (view === 'map') {
      content.replaceChildren(
        h('p', { class: 'list-status', role: 'alert' }, `배당금을 불러오지 못했습니다. ${summaryError.message}`),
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
    content.replaceChildren(emptyNode(per));
    return;
  }
  content.replaceChildren(...mapNode(summary, per, hashOf));
}
