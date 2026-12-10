// 거래 내역(#/trades): 기간·종목·매수/매도·확인 상태 필터, 날짜별 묶음, 더 보기. 줄을 누르면 수정 시트.
// 조건은 주소에 남긴다(#/trades?from=&to=&instrument=&no_instrument=1&no_amount=1&no_pnl=1&side=&status=&order=).
// 순서(F22): '최신순 ↓ / 오래된순 ↑' 한 단추. GET /api/trades?order=asc|desc, 날짜 묶음도 같은 순서(서버 순서대로 묶는다).
// 주소의 order가 우선이고 이 기기에 기억한다. 주소에 없으면 기억한 값(없으면 최신순)으로 열고, 오래된순이면 주소에 싣는다.

import { h } from './dom.js';
import { groupDigits, normalizeName } from './format.js';
import { PERIODS, isValidYmd, periodRange, todayYmd } from './dates.js';
import { tradePager } from './trades.js';
import { recordButton, recordHint } from './components.js';
import { icon } from './icons.js';
import { reportButton } from './issues.js';
import { getDashboard } from './state.js';
import { reviewHash } from './view-review.js';

const SIDE_OPTIONS = [
  ['', '전체'],
  ['buy', '매수'],
  ['sell', '매도'],
];
const STATUS_OPTIONS = [
  ['', '전체'],
  ['needs_review', '확인 전'],
  ['confirmed', '확인됨'],
];
const SIDE_TEXT = { buy: '매수', sell: '매도' };
const STATUS_TEXT = { needs_review: '확인 전', confirmed: '확인됨' };
const ORDERS = ['desc', 'asc'];
export const ORDER_TEXT = { desc: '최신순', asc: '오래된순' };
const ORDER_KEY = 'moa-trades-order';

/** 이 기기에 기억한 순서. 없거나 모르는 값·저장소 오류면 null. 종목 상세의 거래 목록(F25)도 같은 값을 쓴다. */
export function rememberedOrder() {
  try {
    const value = localStorage.getItem(ORDER_KEY);
    return ORDERS.includes(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberOrder(value) {
  if (!ORDERS.includes(value)) return;
  try {
    localStorage.setItem(ORDER_KEY, value);
  } catch {
    // 저장소를 못 써도 주소의 순서로 그대로 동작한다.
  }
}

/**
 * 거래 내역 주소. q: {from, to, instrument, no_instrument, no_amount, no_pnl, side, status, tag, order}.
 * 순서는 오래된순일 때만 싣는다(order=asc, 계약 F22). 없으면 기억한 순서로 열리므로, 최신순으로 바꿀 때는 먼저 기억한다.
 */
export function tradesHash(q = {}) {
  const p = new URLSearchParams();
  if (isValidYmd(q.from)) p.set('from', q.from);
  if (isValidYmd(q.to)) p.set('to', q.to);
  if (q.instrument) p.set('instrument', q.instrument);
  else if (q.no_instrument) p.set('no_instrument', '1');
  if (q.no_amount) p.set('no_amount', '1');
  if (q.no_pnl) p.set('no_pnl', '1');
  if (q.side === 'buy' || q.side === 'sell') p.set('side', q.side);
  if (q.status === 'needs_review' || q.status === 'confirmed') p.set('status', q.status);
  if (q.tag) p.set('tag', q.tag);
  if (q.order === 'asc') p.set('order', 'asc');
  const s = p.toString();
  return s ? `#/trades?${s}` : '#/trades';
}

/**
 * 합계에서 빠진 거래 안내(앱 제보 27): 금액 없는 거래·실현손익 없는 매도를 그 조건의 거래 내역으로 바로 잇는다.
 * counts: {missing_amount, missing_pnl}, base: 지금 보는 기간·범위의 거래 내역 조건, texts: {amount(n), pnl(n)} 안내 문장.
 * 빠진 것이 없으면 null.
 */
export function missingNotes(counts, base, texts) {
  const row = (n, text, key, linkText) =>
    h(
      'div',
      { class: 'missing-row' },
      h('p', null, text(groupDigits(n))),
      h('a', { class: 'btn btn-small', href: tradesHash({ ...base, [key]: true }) }, `${linkText} ${groupDigits(n)}건 보기`),
    );
  const amount = Number(counts && counts.missing_amount) || 0;
  const pnl = Number(counts && counts.missing_pnl) || 0;
  const rows = [
    amount > 0 ? row(amount, texts.amount, 'no_amount', '금액 없는 거래') : null,
    pnl > 0 ? row(pnl, texts.pnl, 'no_pnl', '실현손익 없는 매도') : null,
  ].filter(Boolean);
  return rows.length ? h('div', { class: 'notice notice-soft missing-notes' }, rows) : null;
}

/**
 * 확인 안내 글(0.24.4, 앱 제보 65에서 홈에서 옮김): 확인 전 거래·값이 다른 같은 날 거래 수. 둘 다 0이면 null.
 */
export function reviewNoticeText(unconfirmed, conflicts) {
  const parts = [];
  if (unconfirmed > 0) parts.push(`자동 인식 등 확인 전 거래 ${groupDigits(unconfirmed)}건이 합계에 들어 있습니다.`);
  if (conflicts > 0) parts.push(`값이 다른 같은 날 거래 ${groupDigits(conflicts)}건을 확인해 주세요.`);
  return parts.length ? parts.join(' ') : null;
}

/**
 * 거래 내역 위 확인 안내(한 통로): 전체 기간 대시보드 합계의 unconfirmed·conflicts로 채운다.
 * 주 버튼 '확인하기'(확인 화면), 보조 '확인된 것만 보기'(이 화면의 확인됨 거르기). 확인된 것만 보는 중이면 숨긴다.
 */
function reviewNotice(q, apply) {
  const slot = h('div', { class: 'review-slot', hidden: true });
  if (q.status === 'confirmed') return slot;
  getDashboard({})
    .then((data) => {
      const t = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
      const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
      const text = reviewNoticeText(num(t.unconfirmed), num(t.conflicts));
      if (!text) return;
      slot.replaceChildren(
        h(
          'div',
          { class: 'notice notice-row' },
          h('p', null, text),
          h(
            'div',
            { class: 'notice-actions' },
            h('button', { type: 'button', class: 'btn btn-small btn-quiet', onclick: () => apply({ ...q, status: 'confirmed' }) }, '확인된 것만 보기'),
            h('a', { class: 'btn btn-small btn-primary', href: reviewHash() }, '확인하기'),
          ),
        ),
      );
      slot.hidden = false;
    })
    .catch(() => {});
  return slot;
}

function readQuery(params) {
  const q = {};
  if (isValidYmd(params.get('from'))) q.from = params.get('from');
  if (isValidYmd(params.get('to'))) q.to = params.get('to');
  const inst = normalizeName(params.get('instrument') || '').slice(0, 60);
  if (inst) q.instrument = inst;
  else if (params.get('no_instrument') === '1') q.no_instrument = true;
  if (params.get('no_amount') === '1') q.no_amount = true;
  if (params.get('no_pnl') === '1') q.no_pnl = true;
  if (SIDE_TEXT[params.get('side')]) q.side = params.get('side');
  if (STATUS_TEXT[params.get('status')]) q.status = params.get('status');
  const tag = normalizeName(params.get('tag') || '').slice(0, 20);
  if (tag) q.tag = tag;
  if (ORDERS.includes(params.get('order'))) q.order = params.get('order');
  return q;
}

function hasFilter(q) {
  return Boolean(q.from || q.to || q.instrument || q.no_instrument || q.no_amount || q.no_pnl || q.side || q.status || q.tag);
}

function selectField(id, label, options, value, onChange) {
  const select = h(
    'select',
    { class: 'input', id, value },
    options.map(([v, text]) => h('option', { value: v }, text)),
  );
  select.addEventListener('change', () => onChange(select.value));
  return h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, label), select);
}

export async function renderTrades(container, route, ctx) {
  const q = readQuery(route.params);
  const today = todayYmd();
  // 순서: 주소 → 기억 → 최신순. 주소 값은 기억하고, 기억으로 열었으면(최신순이 아니면) 주소에도 싣는다.
  const askedOrder = q.order || null;
  const order = askedOrder || rememberedOrder() || 'desc';
  q.order = order;
  if (askedOrder) rememberOrder(askedOrder);
  else if (order !== 'desc' && ctx.replaceRoute) ctx.replaceRoute(tradesHash(q));

  function apply(next) {
    ctx.replaceRoute(tradesHash(next));
    ctx.reload();
  }
  // 조건을 지워도 순서는 조건이 아니라 그대로 둔다.
  const clearAll = () => apply({ order });

  // ----- 기간 단추 -----
  const presetOf = PERIODS.find(([key]) => {
    const r = periodRange(key, today);
    return (r.from || undefined) === q.from && (r.to || undefined) === q.to;
  });
  const periodNav = h(
    'div',
    { class: 'segmented segmented-fill', role: 'group', 'aria-label': '기간' },
    PERIODS.map(([key, label]) =>
      h(
        'button',
        {
          type: 'button',
          class: 'seg-btn',
          'aria-pressed': String(Boolean(presetOf) && presetOf[0] === key),
          onclick: () => {
            const r = periodRange(key, today);
            apply({ ...q, from: r.from || undefined, to: r.to || undefined });
          },
        },
        label,
      ),
    ),
  );

  // ----- 매수/매도, 상태 -----
  const quick = h(
    'div',
    { class: 'field-pair' },
    selectField('trades-side', '매수/매도', SIDE_OPTIONS, q.side || '', (v) => apply({ ...q, side: v || undefined })),
    selectField('trades-status', '확인 상태', STATUS_OPTIONS, q.status || '', (v) => apply({ ...q, status: v || undefined })),
  );

  // ----- 종목·기간 직접 지정 -----
  const instIn = h('input', {
    type: 'text',
    class: 'input',
    id: 'trades-inst',
    list: 'dl-instruments',
    maxlength: 60,
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'search',
    placeholder: '종목 이름',
    value: q.instrument || '',
  });
  let noInst = Boolean(q.no_instrument);
  const noInstBtn = h('button', { type: 'button', class: 'btn btn-small toggle-btn', 'aria-pressed': String(noInst) }, '종목 없는 거래만');
  // 누르면 바로 적용한다(종목 칸은 비운다). 다시 누르면 푼다.
  noInstBtn.addEventListener('click', () => {
    noInst = !noInst;
    noInstBtn.setAttribute('aria-pressed', String(noInst));
    if (noInst) instIn.value = '';
    apply({ ...q, instrument: undefined, no_instrument: noInst ? true : undefined });
  });
  instIn.addEventListener('input', () => {
    if (instIn.value.trim() && noInst) {
      noInst = false;
      noInstBtn.setAttribute('aria-pressed', 'false');
    }
  });
  const tagIn = h('input', {
    type: 'text',
    class: 'input',
    id: 'trades-tag',
    list: 'dl-trade-tags',
    maxlength: 20,
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'search',
    placeholder: '태그 이름',
    value: q.tag || '',
  });
  const fromIn = h('input', { type: 'date', class: 'input', id: 'trades-from', min: '1900-01-01', max: '9999-12-31', value: q.from || '' });
  const toIn = h('input', { type: 'date', class: 'input', id: 'trades-to', min: '1900-01-01', max: '9999-12-31', value: q.to || '' });
  const customMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const customForm = h(
    'form',
    { class: 'filter-grid', novalidate: true },
    h(
      'div',
      { class: 'field' },
      h('label', { class: 'field-label', for: 'trades-inst' }, '종목'),
      instIn,
      h('div', { class: 'toggle-row' }, noInstBtn),
    ),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'trades-tag' }, '태그'), tagIn),
    h(
      'div',
      { class: 'field-pair date-range-fields' },
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'trades-from' }, '시작일'), fromIn),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'trades-to' }, '종료일'), toIn),
    ),
    customMsg,
    h(
      'div',
      { class: 'filter-actions' },
      h('button', { type: 'button', class: 'btn', onclick: clearAll }, '모두 지우기'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, '적용'),
    ),
  );
  customForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const from = fromIn.value;
    const to = toIn.value;
    if ((from && !isValidYmd(from)) || (to && !isValidYmd(to))) {
      customMsg.textContent = '달력에 있는 날짜를 고르세요.';
      return;
    }
    if (from && to && from > to) {
      customMsg.textContent = '시작일이 종료일보다 늦습니다.';
      return;
    }
    const instrument = normalizeName(instIn.value).slice(0, 60);
    const tag = normalizeName(tagIn.value).replace(/^#/, '').slice(0, 20);
    apply({
      ...q,
      from: from || undefined,
      to: to || undefined,
      instrument: instrument || undefined,
      no_instrument: !instrument && noInst ? true : undefined,
      tag: tag || undefined,
    });
  });
  const custom = h(
    'details',
    { class: 'card filters', open: Boolean(q.instrument || q.no_instrument || q.tag || ((q.from || q.to) && !presetOf)) },
    h('summary', { class: 'filters-summary' }, '종목·태그·기간 직접 지정'),
    customForm,
  );

  // ----- 조건 줄 -----
  const conds = [];
  if (q.from || q.to) conds.push(`${q.from || '처음'} ~ ${q.to || '끝'}`);
  if (q.instrument) conds.push(q.instrument);
  if (q.no_instrument) conds.push('종목 없음');
  if (q.no_amount) conds.push('금액 없음');
  if (q.no_pnl) conds.push('실현손익 없는 매도');
  if (q.side) conds.push(SIDE_TEXT[q.side]);
  if (q.status) conds.push(STATUS_TEXT[q.status]);
  if (q.tag) conds.push(`#${q.tag}`);
  const countText = h('p', { class: 'trades-count', role: 'status' });
  // 순서 한 단추: 글자는 지금 순서, 누르면 반대로. 화살표는 꾸밈이고 뜻은 접근성 이름에 쓴다.
  const nextOrder = order === 'asc' ? 'desc' : 'asc';
  const orderBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-small order-toggle',
      'aria-label': `순서: ${ORDER_TEXT[order]}. 누르면 ${ORDER_TEXT[nextOrder]}으로 바꿉니다.`,
      onclick: () => {
        rememberOrder(nextOrder);
        apply({ ...q, order: nextOrder });
      },
    },
    ORDER_TEXT[order],
    h('span', { 'aria-hidden': 'true' }, order === 'asc' ? ' ↑' : ' ↓'),
  );
  const condLine = h(
    'div',
    { class: 'cond-line' },
    h('p', { class: 'hint' }, conds.length ? `조건: ${conds.join(' · ')}` : '모든 거래'),
    conds.length ? h('button', { type: 'button', class: 'btn btn-small', onclick: clearAll }, '조건 지우기') : null,
  );
  // 합계에서 빠진 거래만 보는 거르기(앱 제보 27): 눈에 띄는 칩으로 두고 ×로 바로 푼다.
  const missingChip = (text, key) =>
    h(
      'span',
      { class: 'chip' },
      h('span', { class: 'chip-text' }, text),
      h('button', { type: 'button', class: 'chip-remove', 'aria-label': `${text} 거르기 지우기`, onclick: () => apply({ ...q, [key]: undefined }) }, '×'),
    );
  const missingChips =
    q.no_amount || q.no_pnl
      ? h(
          'div',
          { class: 'chips' },
          q.no_amount ? missingChip('금액 없는 거래만', 'no_amount') : null,
          q.no_pnl ? missingChip('실현손익 없는 매도만', 'no_pnl') : null,
        )
      : null;

  // ----- 목록 -----
  const query = {
    from: q.from,
    to: q.to,
    instrument: q.instrument,
    no_instrument: q.no_instrument ? 1 : undefined,
    no_amount: q.no_amount ? 1 : undefined,
    no_pnl: q.no_pnl ? 1 : undefined,
    side: q.side,
    status: q.status,
    tag: q.tag,
    // 최신순은 서버 기본이라 보내지 않는다(옛 서버도 같은 목록). 이어 불러오기도 같은 순서다.
    order: order === 'asc' ? 'asc' : undefined,
  };
  const pager = tradePager({
    query,
    pageSize: 50,
    groupByDate: true,
    rowOpts: { confirmable: true },
    onFirst: (total) => {
      countText.textContent = typeof total === 'number' ? `거래 ${groupDigits(total)}건` : '';
    },
    renderEmpty: () =>
      hasFilter(q)
        ? h(
            'div',
            { class: 'empty' },
            h('p', null, '조건에 맞는 거래가 없습니다.'),
            h('button', { type: 'button', class: 'btn', onclick: clearAll }, '조건 지우기'),
          )
        : h(
            'div',
            { class: 'empty' },
            h('p', { class: 'empty-title' }, '아직 거래 기록이 없습니다.'),
            h('p', null, recordHint()),
            h('div', { class: 'empty-actions' }, recordButton()),
          ),
  });

  container.replaceChildren(
    h(
      'section',
      { class: 'view trades-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '거래 내역'),
        h(
          'div',
          { class: 'head-actions' },
          reportButton(),
          // 배당금·이자는 거래가 아니라 따로 본다(F24·F34).
          h('a', { class: 'btn btn-small', href: '#/dividends' }, '배당·이자'),
        ),
      ),
      reviewNotice(q, apply),
      periodNav,
      quick,
      custom,
      missingChips,
      condLine,
      h('div', { class: 'trades-list-head' }, countText, orderBtn),
      h('section', { class: 'card list-card' }, pager.el),
    ),
  );
  if (ctx.setRefresher) ctx.setRefresher(() => pager.refresh());
  await pager.load();
}
