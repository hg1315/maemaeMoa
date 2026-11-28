// 거래 내역(#/trades): 기간·종목·매수/매도·확인 상태 필터, 날짜별 묶음, 더 보기. 줄을 누르면 수정 시트.
// 조건은 주소에 남긴다(#/trades?from=&to=&instrument=&no_instrument=1&side=&status=).

import { h } from './dom.js';
import { groupDigits, normalizeName } from './format.js';
import { PERIODS, isValidYmd, periodRange, todayYmd } from './dates.js';
import { openTradeDialog, tradePager } from './trades.js';
import { icon } from './icons.js';
import { reportButton } from './issues.js';
import { bumpData } from './state.js';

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

/** 거래 내역 주소. q: {from, to, instrument, no_instrument, side, status} */
export function tradesHash(q = {}) {
  const p = new URLSearchParams();
  if (isValidYmd(q.from)) p.set('from', q.from);
  if (isValidYmd(q.to)) p.set('to', q.to);
  if (q.instrument) p.set('instrument', q.instrument);
  else if (q.no_instrument) p.set('no_instrument', '1');
  if (q.side === 'buy' || q.side === 'sell') p.set('side', q.side);
  if (q.status === 'needs_review' || q.status === 'confirmed') p.set('status', q.status);
  if (q.tag) p.set('tag', q.tag);
  const s = p.toString();
  return s ? `#/trades?${s}` : '#/trades';
}

function readQuery(params) {
  const q = {};
  if (isValidYmd(params.get('from'))) q.from = params.get('from');
  if (isValidYmd(params.get('to'))) q.to = params.get('to');
  const inst = normalizeName(params.get('instrument') || '').slice(0, 60);
  if (inst) q.instrument = inst;
  else if (params.get('no_instrument') === '1') q.no_instrument = true;
  if (SIDE_TEXT[params.get('side')]) q.side = params.get('side');
  if (STATUS_TEXT[params.get('status')]) q.status = params.get('status');
  const tag = normalizeName(params.get('tag') || '').slice(0, 20);
  if (tag) q.tag = tag;
  return q;
}

function hasFilter(q) {
  return Boolean(q.from || q.to || q.instrument || q.no_instrument || q.side || q.status || q.tag);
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

  function apply(next) {
    ctx.replaceRoute(tradesHash(next));
    ctx.reload();
  }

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
      { class: 'field-pair' },
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'trades-from' }, '시작일'), fromIn),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'trades-to' }, '종료일'), toIn),
    ),
    customMsg,
    h(
      'div',
      { class: 'filter-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => apply({}) }, '모두 지우기'),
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
  if (q.side) conds.push(SIDE_TEXT[q.side]);
  if (q.status) conds.push(STATUS_TEXT[q.status]);
  if (q.tag) conds.push(`#${q.tag}`);
  const countText = h('p', { class: 'trades-count', role: 'status' });
  const condLine = h(
    'div',
    { class: 'cond-line' },
    h('p', { class: 'hint' }, conds.length ? `조건: ${conds.join(' · ')}` : '모든 거래'),
    conds.length ? h('button', { type: 'button', class: 'btn btn-small', onclick: () => apply({}) }, '조건 지우기') : null,
  );

  // ----- 목록 -----
  const query = {
    from: q.from,
    to: q.to,
    instrument: q.instrument,
    no_instrument: q.no_instrument ? 1 : undefined,
    side: q.side,
    status: q.status,
    tag: q.tag,
  };
  const pager = tradePager({
    query,
    pageSize: 50,
    groupByDate: true,
    rowOpts: { thumb: true, confirmable: true },
    onFirst: (total) => {
      countText.textContent = typeof total === 'number' ? `거래 ${groupDigits(total)}건` : '';
    },
    renderEmpty: () =>
      hasFilter(q)
        ? h(
            'div',
            { class: 'empty' },
            h('p', null, '조건에 맞는 거래가 없습니다.'),
            h('button', { type: 'button', class: 'btn', onclick: () => apply({}) }, '조건 지우기'),
          )
        : h(
            'div',
            { class: 'empty' },
            h('p', { class: 'empty-title' }, '아직 거래 기록이 없습니다.'),
            h(
              'div',
              { class: 'empty-actions' },
              h('a', { class: 'btn btn-primary', href: '#/upload' }, '캡처 올리기'),
              h('button', { type: 'button', class: 'btn', onclick: addTrade }, '거래 직접 입력'),
            ),
          ),
  });

  function addTrade() {
    const defaults = {};
    if (q.instrument) defaults.instrument = q.instrument;
    if (q.tag) defaults.tags = [q.tag];
    if (q.side) defaults.side = q.side;
    openTradeDialog({ defaults, onSaved: () => pager.refresh() });
  }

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
          // 당겨서 새로 고침과 같은 일
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': '새로 고침', onclick: () => { bumpData(); ctx.reload(); } }, icon('refresh')),
          reportButton(),
          h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: addTrade }, '거래 입력'),
        ),
      ),
      periodNav,
      quick,
      custom,
      condLine,
      countText,
      h('section', { class: 'card list-card' }, pager.el),
    ),
  );
  if (ctx.setRefresher) ctx.setRefresher(() => pager.refresh());
  await pager.load();
}
