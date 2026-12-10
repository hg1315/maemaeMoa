// 배당금·이자(계약 F24·F34): 줄 표시, 목록(더 보기), 입력·수정 시트.
// - 배당금과 이자는 거래가 아니다. 실현손익·매수·매도 합계에 섞지 않는다.
// - 0.23.4(앱 제보 49): 받은 돈(수익)이므로 금액은 손익과 같은 색(+ 빨강, - 파랑, 0 기본)으로 보인다(incomeNode).
// - 저장하는 값은 사용자가 적은 값뿐이다. 주당 배당금·수익률은 계산하지도 보이지도 않는다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, instrumentPickerButton, openModal, toast, vibrate } from './components.js';
import { foldName, formatShares, formatWon, groupDigits, isNum, normalizeName, signClass } from './format.js';
import { formatDateLong, formatDateWeekday, formatMonth, isValidYmd, todayYmd } from './dates.js';
import { numberInput, parseDigits } from './trades.js';

/** 배당금·이자 금액(0.23.4, 앱 제보 49): 글자는 formatWon 그대로, 색은 손익과 같다(+ 빨강, - 파랑). */
export function incomeNode(n) {
  return h('span', { class: `income ${signClass(n)}` }, formatWon(n));
}

const MAX_ABS = 1e13;
const MAX_LIMIT = 500;

export const DIVIDENDS_UNSUPPORTED = '이 서버는 아직 배당금 기록을 지원하지 않습니다. 서버를 0.16.0 이상으로 올리면 쓸 수 있습니다.';

/** 배당금 API가 없는 옛 서버의 응답인가(경로 없음 404·허용 안 됨 405). */
export function isDividendsUnsupported(err) {
  return Boolean(err) && (err.status === 404 || err.status === 405);
}

// ---------- 종류(F34): 배당금 | 이자 ----------

export const KINDS = ['dividend', 'interest'];
export const KIND_TEXT = { dividend: '배당금', interest: '이자' };
const KIND_KEY = 'moa-dividend-kind';
const DEFAULT_ACCOUNT = 'CMA';

/** 기록의 종류. kind가 없으면(옛 서버) 배당금이다. */
export function kindOf(item) {
  return item && item.kind === 'interest' ? 'interest' : 'dividend';
}

/** summary 응답이 종류(kind)를 아는 서버의 것인가. 옛 서버는 dividend_amount·interest_amount를 싣지 않는다. */
export function summaryKnowsKind(res) {
  return Boolean(res) && typeof res === 'object' && 'dividend_amount' in res && 'interest_amount' in res;
}

function rememberedKind() {
  try {
    return KINDS.includes(localStorage.getItem(KIND_KEY)) ? localStorage.getItem(KIND_KEY) : null;
  } catch {
    return null;
  }
}

function rememberKind(kind) {
  try {
    localStorage.setItem(KIND_KEY, kind);
  } catch {
    // 저장소를 못 써도 이번 시트에서는 그대로 동작한다.
  }
}

// 서버가 이자를 아는지와 전에 쓴 계좌 이름. 한 번 물어 본 결과를 기억하고, 이자를 저장하면 다시 묻는다.
let interestProbe = null;

/** {supported: true|false|null(모름), accounts: [이름]} */
function probeInterest() {
  if (!interestProbe) {
    interestProbe = api.dividendSummary({ kind: 'interest' }).then(
      (res) => {
        const supported = summaryKnowsKind(res);
        const rows = supported && Array.isArray(res.by_instrument) ? res.by_instrument : [];
        const accounts = [];
        for (const row of rows) {
          if (row && kindOf(row) === 'interest' && typeof row.instrument === 'string' && row.instrument && !accounts.includes(row.instrument)) {
            accounts.push(row.instrument);
          }
        }
        return { supported, accounts };
      },
      (err) => {
        interestProbe = null;
        return { supported: isDividendsUnsupported(err) ? false : null, accounts: [] };
      },
    );
  }
  return interestProbe;
}

// ---------- 종목별 배당금 합(F35) ----------

/**
 * 기간 안 종목별 배당금 합: Map(접은 이름 → 원). 이자는 빼고, 같은 종목 판정은 거래와 같은 이름 접기다.
 * range: {from, to}(없으면 전체 기간). 요약 API가 없거나 실패하면 reject한다(부르는 쪽에서 배당금 칸만 숨긴다).
 */
export async function dividendTotalsByName(range = {}) {
  const res = await api.dividendSummary({ from: range.from, to: range.to, kind: 'dividend' });
  if (!res || !Array.isArray(res.by_instrument)) throw new Error('배당금 합계를 읽지 못했습니다.');
  const totals = new Map();
  for (const row of res.by_instrument) {
    if (!row || kindOf(row) !== 'dividend' || typeof row.instrument !== 'string' || !isNum(row.amount)) continue;
    const key = foldName(row.instrument);
    totals.set(key, (totals.get(key) || 0) + row.amount);
  }
  return totals;
}

// ---------- 배당금 한 줄 ----------

/**
 * 배당금 한 줄: 날짜·종목·수량·금액. onEdit가 있으면 눌러서 고치기·지우기 시트를 연다.
 * showInstrument: 종목 상세처럼 종목이 이미 정해진 곳에서는 뺀다.
 * 종류는 아바타와 받은 금액 설명으로 표시하고, 이름 옆에 중복 배지를 붙이지 않는다(0.24.8, 앱 제보 71).
 */
export function dividendRow(item, { onEdit, showDate = true, showInstrument = true } = {}) {
  const name = typeof item.instrument === 'string' ? item.instrument : '';
  const interest = kindOf(item) === 'interest';
  // 이자에는 수량이 없으므로 수량 자리를 비운다(F34).
  const qty = interest ? null : isNum(item.quantity) ? formatShares(item.quantity) : '수량 —';
  const line = [];
  if (showDate && isValidYmd(item.date)) line.push(formatDateWeekday(item.date));
  if (showInstrument && qty) line.push(qty);
  const head = showInstrument ? name : qty || name;
  const body = h(
    'span',
    { class: 'trade-body' },
    h(
      'span',
      { class: 'trade-inst' },
      head,
    ),
    line.length
      ? h(
          'span',
          { class: 'trade-line' },
          line.flatMap((part, i) => [i ? ' ' : null, h('span', { class: 'line-seg' }, i < line.length - 1 ? `${part} ·` : part)]),
        )
      : null,
    item.note ? h('span', { class: 'trade-note' }, item.note) : null,
  );
  const end = h(
    'span',
    { class: 'trade-end' },
    h('span', { class: 'trade-amount num' }, incomeNode(isNum(item.amount) ? item.amount : null)),
    h('span', { class: 'trade-amount-sub' }, interest ? '받은 이자' : '받은 배당금'),
  );
  const avatar = h('span', { class: `trade-avatar div-avatar${interest ? ' int-avatar' : ''}`, 'aria-hidden': 'true' }, interest ? '이자' : '배당');
  const cls = 'trade-main has-avatar';
  const main = onEdit
    ? h('button', { type: 'button', class: cls, onclick: () => onEdit(item) }, avatar, body, end)
    : h('div', { class: `${cls} is-static` }, avatar, body, end);
  return h('li', { class: 'trade dividend', 'data-dividend-id': item.id }, main);
}

// ---------- 배당금 목록 ----------

/**
 * GET /api/dividends 결과를 pageSize씩 붙이는 목록. groupByDate: 날짜 제목 아래에 묶는다(서버 순서 그대로).
 * groupByMonth: 달 제목('2026년 11월') 아래에 묶고 줄에는 날짜를 적지 않는다(이자 목록, 0.20.2 제보 21).
 * onFirst(res): 처음 읽었을 때와 다시 읽을 때마다 응답({items,total,total_amount})으로 부른다.
 * onError(err): 처음 읽기가 실패했을 때. 옛 서버(배당금 API 없음)도 여기로 온다.
 * onChange(): 시트에서 고치거나 지운 뒤.
 */
export function dividendPager({ query, pageSize = 100, groupByDate = false, groupByMonth = false, rowOpts = {}, renderEmpty, onFirst, onError, onChange }) {
  const body = h('div', { class: 'tpager-body' });
  const status = h('p', { class: 'list-status', role: 'status' });
  const retryBtn = h('button', { type: 'button', class: 'btn', hidden: true }, '다시 시도');
  const moreBtn = h('button', { type: 'button', class: 'btn btn-block', hidden: true }, '더 보기');
  const el = h('div', { class: 'tpager' }, body, status, retryBtn, moreBtn);

  let items = [];
  let total = null;
  let token = 0;
  let busy = false;
  let lastAction = 'first';
  let listEl = null;
  let groupKey = null;

  function changed() {
    refresh();
    if (onChange) onChange();
  }

  function append(list) {
    for (const item of list) {
      if (groupByDate || groupByMonth) {
        const day = isValidYmd(item.date) ? item.date : '';
        const key = groupByMonth ? day.slice(0, 7) : day;
        if (!listEl || key !== groupKey) {
          groupKey = key;
          listEl = h('ul', { class: 'trade-list' });
          const title = key ? (groupByMonth ? formatMonth(key) : formatDateLong(key)) : '날짜 없음';
          body.append(h('section', { class: 'group' }, h('h3', { class: 'group-title' }, title), listEl));
        }
      } else if (!listEl) {
        listEl = h('ul', { class: 'trade-list' });
        body.append(listEl);
      }
      listEl.append(
        dividendRow(item, {
          ...(groupByDate || groupByMonth ? { showDate: false } : {}),
          ...rowOpts,
          onEdit: (d) => openDividendDialog({ dividend: d, onSaved: changed, onDeleted: changed }),
        }),
      );
    }
  }

  function renderMore() {
    const remaining = total === null ? 0 : Math.max(0, total - items.length);
    moreBtn.hidden = remaining <= 0;
    moreBtn.textContent = `더 보기 (남은 ${groupDigits(remaining)}건)`;
  }

  async function fetchPage(limit, offset) {
    const res = await api.listDividends({ ...query, limit, offset });
    return {
      res,
      list: Array.isArray(res.items) ? res.items.filter((d) => d && typeof d === 'object') : [],
      count: typeof res.total === 'number' ? res.total : null,
    };
  }

  async function refresh() {
    token += 1;
    const mine = token;
    lastAction = 'refresh';
    retryBtn.hidden = true;
    const limit = Math.min(MAX_LIMIT, Math.max(pageSize, items.length));
    if (!items.length) status.textContent = '불러오는 중…';
    try {
      const { res, list, count } = await fetchPage(limit, 0);
      if (mine !== token) return;
      items = list;
      total = count;
      status.textContent = '';
      body.replaceChildren();
      listEl = null;
      groupKey = null;
      if (!items.length) body.append(renderEmpty ? renderEmpty() : h('p', { class: 'empty' }, '배당금 기록이 없습니다.'));
      else append(items);
      renderMore();
      if (onFirst) onFirst(res);
    } catch (err) {
      if (mine !== token) return;
      if (onError && onError(err) === true) {
        status.textContent = '';
        return;
      }
      status.textContent = `배당금을 불러오지 못했습니다. ${err.message}`;
      retryBtn.hidden = false;
    }
  }

  async function more() {
    if (busy) return;
    busy = true;
    token += 1;
    const mine = token;
    lastAction = 'more';
    moreBtn.disabled = true;
    retryBtn.hidden = true;
    status.textContent = '불러오는 중…';
    try {
      const { list, count } = await fetchPage(pageSize, items.length);
      if (mine !== token) return;
      items = items.concat(list);
      total = count;
      status.textContent = '';
      append(list);
      if (!list.length) total = items.length;
      renderMore();
    } catch (err) {
      if (mine === token) {
        status.textContent = `배당금을 더 불러오지 못했습니다. ${err.message}`;
        retryBtn.hidden = false;
      }
    } finally {
      busy = false;
      moreBtn.disabled = false;
    }
  }

  moreBtn.addEventListener('click', more);
  retryBtn.addEventListener('click', () => (lastAction === 'more' ? more() : refresh()));

  return { el, load: refresh, refresh };
}

// ---------- 입력·수정 시트 ----------

const ERROR_FIELDS = [
  ['수량', 'quantity'],
  ['금액', 'amount'],
  ['날짜', 'date'],
  ['계좌', 'instrument'],
  ['종목', 'instrument'],
  ['메모', 'note'],
  ['종류', 'kind'],
];
const SERVER_FIELDS = ['date', 'instrument', 'quantity', 'amount', 'note', 'kind'];

function fieldForError(err) {
  if (err.field && SERVER_FIELDS.includes(err.field)) return err.field;
  for (const [word, key] of ERROR_FIELDS) if (err.message.includes(word)) return key;
  return null;
}

/**
 * 배당금·이자 입력(dividend 없음) 또는 고치기·지우기 시트(F24·F34).
 * 맨 위의 `배당금 | 이자` 전환은 마지막으로 고른 것을 이 기기에 기억한다(처음은 배당금).
 * 종목 상세처럼 종목이 정해진 곳(defaults.instrument)에서 열면 배당금으로 연다. 이자를 모르는 옛 서버면 전환을 숨긴다.
 * defaults: {date, instrument}. onSaved(dividend), onDeleted(dividend).
 */
export function openDividendDialog({ dividend = null, defaults = {}, onSaved, onDeleted } = {}) {
  const editing = Boolean(dividend && dividend.id);
  const base = editing ? dividend : {};
  const baseKind = editing ? kindOf(base) : null;
  let kind = editing ? baseKind : defaults.instrument ? 'dividend' : rememberedKind() || 'dividend';
  const titleId = uid('dlg');
  let saving = false;
  let asking = false;
  const fields = {};

  function fieldBox(key, label, control, { hint = null, extra = null } = {}) {
    if (!control.id) control.id = uid('d');
    const msg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
    const hintEl = hint ? h('p', { class: 'field-hint', id: uid('hint') }, hint) : null;
    control.setAttribute('aria-describedby', [msg.id, hintEl ? hintEl.id : null].filter(Boolean).join(' '));
    fields[key] = { control, msg };
    return h('div', { class: 'field', 'data-field': key }, h('label', { class: 'field-label', for: control.id }, label), control, extra, hintEl, msg);
  }

  const dateIn = h('input', {
    type: 'date',
    class: 'input',
    required: true,
    min: '1900-01-01',
    max: '9999-12-31',
    value: editing ? base.date : isValidYmd(defaults.date) ? defaults.date : todayYmd(),
  });
  // 이자는 받은 날 대신 받은 달만 고른다(제보 24). 저장은 그 달 1일, 고칠 때 달이 같으면 원래 날짜를 둔다.
  const monthIn = h('input', {
    type: 'month',
    class: 'input',
    required: true,
    min: '1900-01',
    max: '9999-12',
    placeholder: '2026-12',
    value: (dateIn.value || '').slice(0, 7),
  });
  const instIn = h('input', {
    type: 'text',
    class: 'input',
    list: 'dl-instruments',
    maxlength: 60,
    required: true,
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'next',
    placeholder: '종목 이름',
    value: editing && baseKind === 'dividend' ? base.instrument || '' : defaults.instrument || '',
  });
  const acctIn = h('input', {
    type: 'text',
    class: 'input',
    maxlength: 60,
    required: true,
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'next',
    placeholder: '계좌 이름',
    value: editing && baseKind === 'interest' ? base.instrument || '' : DEFAULT_ACCOUNT,
  });
  const qtyIn = numberInput(base.quantity);
  const amountIn = numberInput(base.amount);
  amountIn.required = true;
  const noteIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000, value: base.note || '' });

  // 전에 쓴 계좌 이름(서버가 알려 줄 때만). 누르면 계좌 칸에 넣는다.
  const acctChips = h('div', { class: 'chip-row acct-chips', role: 'group', 'aria-label': '전에 쓴 계좌', hidden: true });
  function syncAcctChips() {
    const value = normalizeName(acctIn.value);
    for (const btn of acctChips.children) btn.setAttribute('aria-pressed', String(btn.dataset.name === value));
  }
  function showAccounts(names) {
    const list = [DEFAULT_ACCOUNT, ...names.filter((name) => name !== DEFAULT_ACCOUNT)].slice(0, 8);
    if (list.length < 2) return;
    acctChips.replaceChildren(
      ...list.map((name) =>
        h(
          'button',
          {
            type: 'button',
            class: 'chip-btn chip-btn-small',
            'data-name': name,
            onclick: () => {
              acctIn.value = name;
              acctIn.dispatchEvent(new Event('input'));
              acctIn.focus();
            },
          },
          name,
        ),
      ),
    );
    acctChips.hidden = false;
    syncAcctChips();
  }

  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const deleteBtn = editing ? h('button', { type: 'button', class: 'btn btn-danger btn-block' }, `이 ${KIND_TEXT[baseKind]} 기록 지우기`) : null;

  const instBox = fieldBox('instrument', '종목', instIn, { extra: instrumentPickerButton({ input: instIn }) });
  const acctBox = fieldBox('account', '계좌', acctIn, { extra: acctChips, hint: 'CMA처럼 이자를 받은 계좌 이름을 적습니다.' });
  const qtyBox = fieldBox('quantity', '수량(주, 선택)', qtyIn);
  const pair = h('div', { class: 'field-pair' }, qtyBox, fieldBox('amount', '받은 금액(원)', amountIn));
  const dateBox = fieldBox('date', '받은 날', dateIn);
  const monthBox = fieldBox('month', '받은 달', monthIn);
  const fieldset = h('fieldset', { class: 'fieldset' }, dateBox, monthBox, instBox, acctBox, pair, fieldBox('note', '메모', noteIn));
  const form = h(
    'form',
    { class: 'form sheet-form', novalidate: true },
    fieldset,
    formMsg,
    deleteBtn,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, saveBtn),
  );
  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' });
  const kindBtns = KINDS.map((key) =>
    h('button', { type: 'button', class: 'seg-btn', 'data-kind': key, onclick: () => setKind(key, true) }, KIND_TEXT[key]),
  );
  const kindSwitch = h('div', { class: 'segmented segmented-fill seg-2 kind-switch', role: 'group', 'aria-label': '기록 종류' }, kindBtns);
  const hint = h('p', { class: 'hint' });
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet trade-sheet dividend-sheet', 'aria-labelledby': titleId },
    h('div', { class: 'sheet-head' }, title, kindSwitch, hint),
    form,
  );

  function setKind(next, byUser = false) {
    if (!KINDS.includes(next)) return;
    const changed = next !== kind;
    kind = next;
    const interest = kind === 'interest';
    const word = KIND_TEXT[kind];
    title.textContent = `${word} ${editing ? '고치기' : '입력'}`;
    hint.textContent = interest
      ? '실제로 받은 이자를 적습니다. 이자는 실현손익·매수·매도 합계에 더하지 않고 배당금과 함께 따로 모읍니다.'
      : '실제로 받은 배당금을 적습니다. 배당금은 실현손익·매수·매도 합계에 더하지 않고 따로 모읍니다.';
    for (const btn of kindBtns) btn.setAttribute('aria-pressed', String(btn.dataset.kind === kind));
    // 종류를 바꿀 때 고른 날짜와 달을 서로 맞춘다.
    if (changed && interest && isValidYmd(dateIn.value)) monthIn.value = dateIn.value.slice(0, 7);
    if (changed && !interest && /^\d{4}-\d{2}$/.test(monthIn.value) && dateIn.value.slice(0, 7) !== monthIn.value) dateIn.value = `${monthIn.value}-01`;
    dateBox.hidden = interest;
    monthBox.hidden = !interest;
    instBox.hidden = interest;
    acctBox.hidden = !interest;
    qtyBox.hidden = interest;
    pair.classList.toggle('is-single', interest);
    if (byUser) rememberKind(kind);
    if (changed) clearErrors();
  }
  setKind(kind);

  // 옛 서버(이자를 모름)면 전환을 숨기고 배당금으로만 적는다. 고칠 때도 같다.
  probeInterest().then(({ supported, accounts }) => {
    if (supported === false) {
      kindSwitch.hidden = true;
      if (kind === 'interest' && !editing) setKind('dividend');
      return;
    }
    if (supported) showAccounts(accounts);
  });

  // ----- 오류 -----

  // 서버의 instrument·quantity 오류는 지금 보이는 칸에 단다.
  const keyOf = (key) => {
    if (kind === 'interest' && key === 'instrument') return 'account';
    if (kind === 'interest' && key === 'date') return 'month';
    return key === 'kind' ? null : key;
  };

  function setError(key, message) {
    const f = fields[keyOf(key)];
    if (!f) return false;
    f.msg.textContent = message;
    f.control.setAttribute('aria-invalid', 'true');
    return true;
  }

  function clearError(key) {
    const f = fields[key];
    if (!f) return;
    f.msg.textContent = '';
    f.control.removeAttribute('aria-invalid');
  }

  function clearErrors() {
    for (const key of Object.keys(fields)) clearError(key);
    formMsg.textContent = '';
  }

  function focusField(key) {
    const f = fields[keyOf(key)];
    if (!f) return;
    f.control.focus();
    f.control.scrollIntoView({ block: 'center' });
  }

  for (const [key, control, type] of [
    ['date', dateIn, 'change'],
    ['month', monthIn, 'change'],
    ['instrument', instIn, 'input'],
    ['account', acctIn, 'input'],
    ['quantity', qtyIn, 'input'],
    ['amount', amountIn, 'input'],
    ['note', noteIn, 'input'],
  ]) {
    control.addEventListener(type, () => {
      clearError(key);
      formMsg.textContent = '';
    });
  }
  acctIn.addEventListener('input', syncAcctChips);

  // ----- 값 -----

  const digitsKey = (input) => input.value.replace(/[,\s]/g, '');
  // 새 기록은 종류만 바꿔서는 버릴 내용이 생기지 않는다.
  const snapshot = () =>
    JSON.stringify([editing ? kind : '', dateIn.value, monthIn.value, instIn.value.trim(), acctIn.value.trim(), digitsKey(qtyIn), digitsKey(amountIn), noteIn.value]);

  /** 숫자로 읽을 수 없는 칸과 빈 필수 칸만 여기서 막는다. 그 밖의 규칙은 서버가 판단한다. */
  function collect() {
    const errors = [];
    const interest = kind === 'interest';
    let date = dateIn.value;
    if (interest) {
      const month = monthIn.value.trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) errors.push(['month', '받은 달을 고르세요.']);
      else date = editing && typeof base.date === 'string' && base.date.slice(0, 7) === month ? base.date : `${month}-01`;
    } else if (!isValidYmd(dateIn.value)) errors.push(['date', '받은 날을 고르세요.']);
    const instrument = normalizeName((interest ? acctIn : instIn).value);
    if (!instrument) errors.push(['instrument', interest ? '계좌 이름을 넣으세요.' : '종목을 넣으세요.']);
    const read = (key, input) => {
      const n = parseDigits(input.value);
      if (n === null) return null;
      if (Number.isNaN(n)) {
        errors.push([key, '숫자만 넣으세요. 쉼표는 넣어도 됩니다.']);
        return null;
      }
      if (!Number.isSafeInteger(n) || n >= MAX_ABS) {
        errors.push([key, '10조 미만으로 넣으세요.']);
        return null;
      }
      return n;
    };
    const quantity = interest ? null : read('quantity', qtyIn);
    const amount = read('amount', amountIn);
    if (amount === null && !errors.some(([key]) => key === 'amount')) errors.push(['amount', '받은 금액을 넣으세요.']);
    if (errors.length) return { errors };
    const value = { date, instrument, quantity, amount, note: noteIn.value };
    // 옛 서버에는 kind를 보내지 않는다(배당금만 있다). 이자는 저장 전에 서버가 아는지 확인한다.
    if (interest || (editing && baseKind !== kind)) value.kind = kind;
    return { value };
  }

  function setBusy(busy, label) {
    fieldset.disabled = busy;
    saveBtn.disabled = busy;
    cancelBtn.disabled = busy;
    for (const btn of kindBtns) btn.disabled = busy;
    if (deleteBtn) deleteBtn.disabled = busy;
    saveBtn.textContent = busy && label ? label : '저장';
  }

  function showServerError(err) {
    if (err.status === 401) {
      formMsg.textContent = '로그인이 끊겨 저장하지 못했습니다. 입력한 내용은 그대로 있으니 저장을 다시 누르세요.';
      return;
    }
    // 새로 만들 때의 404·405는 배당금 API가 없는 옛 서버다(고칠 때의 404는 서버 문장 그대로).
    if (!editing && isDividendsUnsupported(err)) {
      formMsg.textContent = DIVIDENDS_UNSUPPORTED;
      return;
    }
    const key = err.status === 422 ? fieldForError(err) : null;
    if (key && setError(key, err.message)) focusField(key);
    else formMsg.textContent = err.message;
  }

  // ----- 열고 닫기 -----

  let initial = null;
  const isDirty = () => initial !== null && snapshot() !== initial;
  const close = openModal(dialog, {
    keepOpen: () => {
      if (saving) return true;
      if (!isDirty()) return false;
      setTimeout(requestClose, 0);
      return true;
    },
  });
  initial = snapshot();

  async function askDiscard() {
    if (asking) return false;
    asking = true;
    const ok = await confirmDialog({
      title: '입력한 내용을 버릴까요?',
      message: `저장하지 않은 ${KIND_TEXT[kind]} 내용은 사라집니다.`,
      confirmLabel: '버리기',
      cancelLabel: '계속 입력',
      danger: true,
    });
    asking = false;
    return ok;
  }

  async function requestClose() {
    if (saving) return;
    if (isDirty() && !(await askDiscard())) return;
    close();
  }

  cancelBtn.addEventListener('click', requestClose);
  dialog.addEventListener('cancel', (event) => {
    if (!event.cancelable) return;
    event.preventDefault();
    requestClose();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    clearErrors();
    const result = collect();
    if (result.errors) {
      vibrate([15, 60, 15]);
      for (const [key, message] of result.errors) setError(key, message);
      focusField(result.errors[0][0]);
      return;
    }
    let body = result.value;
    if (editing) {
      const patch = {};
      for (const [key, value] of Object.entries(body)) {
        const before = key === 'note' ? base.note || '' : key === 'kind' ? baseKind : base[key] ?? null;
        if (value !== before) patch[key] = value;
      }
      if (!Object.keys(patch).length) {
        formMsg.textContent = '바뀐 내용이 없습니다.';
        return;
      }
      body = patch;
    }
    const savedKind = kind;
    saving = true;
    setBusy(true, '저장하는 중…');
    try {
      // 이자를 모르는 옛 서버는 kind를 버리고 배당금으로 저장하므로 미리 막는다.
      if (body.kind === 'interest' && (await probeInterest()).supported === false) {
        vibrate([15, 60, 15]);
        saving = false;
        setBusy(false);
        kindSwitch.hidden = true;
        formMsg.textContent = '이 서버는 아직 이자 기록을 지원하지 않습니다. 서버를 0.20.0 이상으로 올리면 쓸 수 있습니다.';
        return;
      }
      const saved = editing ? await api.patchDividend(base.id, body) : await api.createDividend(body);
      if (savedKind === 'interest') interestProbe = null;
      bumpData();
      close();
      const word = KIND_TEXT[savedKind];
      toast(editing ? `${word} 기록을 고쳤습니다` : savedKind === 'interest' ? '이자를 기록했습니다' : '배당금을 기록했습니다', { tone: 'success' });
      if (onSaved) onSaved(saved);
    } catch (err) {
      vibrate([15, 60, 15]);
      saving = false;
      setBusy(false);
      showServerError(err);
    }
  });

  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (saving) return;
      const word = KIND_TEXT[baseKind];
      const ok = await confirmDialog({
        title: `이 ${word} 기록을 지울까요?`,
        message: '지우면 되돌릴 수 없습니다.',
        confirmLabel: '지우기',
        danger: true,
      });
      if (!ok || saving) return;
      saving = true;
      setBusy(true, '지우는 중…');
      try {
        await api.deleteDividend(base.id);
        if (baseKind === 'interest') interestProbe = null;
        bumpData();
        close();
        toast(`${word} 기록을 지웠습니다`);
        if (onDeleted) onDeleted(base);
      } catch (err) {
        vibrate([15, 60, 15]);
        saving = false;
        setBusy(false);
        formMsg.textContent = err.message;
      }
    });
  }

  // 자판의 Enter: 다음 칸으로, 금액 칸에서는 저장. 숨은 칸은 건너뛴다.
  const order = [instIn, acctIn, qtyIn, amountIn];
  for (const el of order) {
    el.setAttribute('enterkeyhint', el === amountIn ? 'done' : 'next');
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      const next = order.slice(order.indexOf(el) + 1).find((input) => !input.closest('[hidden]'));
      if (next) next.focus();
      else if (form.requestSubmit) form.requestSubmit(saveBtn);
      else saveBtn.click();
    });
  }

  focusSheetStart(title, editing ? null : kind === 'interest' ? acctIn : instIn);
  return close;
}
