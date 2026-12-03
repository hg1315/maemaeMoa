// 배당금(계약 F24): 줄 표시, 목록(더 보기), 입력·수정 시트.
// - 배당금은 거래가 아니다. 실현손익·매수·매도 합계에 섞지 않고, 손익이 아니므로 빨강·파랑을 쓰지 않는다.
// - 저장하는 값은 사용자가 적은 값뿐이다. 주당 배당금·수익률은 계산하지도 보이지도 않는다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, instrumentPickerButton, openModal, toast } from './components.js';
import { formatShares, formatWon, groupDigits, isNum, normalizeName } from './format.js';
import { formatDateLong, formatDateWeekday, isValidYmd, todayYmd } from './dates.js';
import { numberInput, parseDigits } from './trades.js';

const MAX_ABS = 1e13;
const MAX_LIMIT = 500;

export const DIVIDENDS_UNSUPPORTED = '이 서버는 아직 배당금 기록을 지원하지 않습니다. 서버를 0.16.0 이상으로 올리면 쓸 수 있습니다.';

/** 배당금 API가 없는 옛 서버의 응답인가(경로 없음 404·허용 안 됨 405). */
export function isDividendsUnsupported(err) {
  return Boolean(err) && (err.status === 404 || err.status === 405);
}

// ---------- 배당금 한 줄 ----------

/**
 * 배당금 한 줄: 날짜·종목·수량·금액. onEdit가 있으면 눌러서 고치기·지우기 시트를 연다.
 * showInstrument: 종목 상세처럼 종목이 이미 정해진 곳에서는 뺀다.
 */
export function dividendRow(item, { onEdit, showDate = true, showInstrument = true } = {}) {
  const name = typeof item.instrument === 'string' ? item.instrument : '';
  const qty = isNum(item.quantity) ? formatShares(item.quantity) : '수량 —';
  const line = [];
  if (showDate && isValidYmd(item.date)) line.push(formatDateWeekday(item.date));
  if (showInstrument) line.push(qty);
  const body = h(
    'span',
    { class: 'trade-body' },
    h('span', { class: 'trade-inst' }, showInstrument ? name : qty),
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
    h('span', { class: 'trade-amount num' }, formatWon(isNum(item.amount) ? item.amount : null)),
    h('span', { class: 'trade-amount-sub' }, '받은 배당금'),
  );
  const avatar = h('span', { class: 'trade-avatar div-avatar', 'aria-hidden': 'true' }, '배당');
  const cls = 'trade-main has-avatar';
  const main = onEdit
    ? h('button', { type: 'button', class: cls, onclick: () => onEdit(item) }, avatar, body, end)
    : h('div', { class: `${cls} is-static` }, avatar, body, end);
  return h('li', { class: 'trade dividend', 'data-dividend-id': item.id }, main);
}

// ---------- 배당금 목록 ----------

/**
 * GET /api/dividends 결과를 pageSize씩 붙이는 목록. groupByDate: 날짜 제목 아래에 묶는다(서버 순서 그대로).
 * onFirst(res): 처음 읽었을 때와 다시 읽을 때마다 응답({items,total,total_amount})으로 부른다.
 * onError(err): 처음 읽기가 실패했을 때. 옛 서버(배당금 API 없음)도 여기로 온다.
 * onChange(): 시트에서 고치거나 지운 뒤.
 */
export function dividendPager({ query, pageSize = 100, groupByDate = false, rowOpts = {}, renderEmpty, onFirst, onError, onChange }) {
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
      if (groupByDate) {
        const key = isValidYmd(item.date) ? item.date : '';
        if (!listEl || key !== groupKey) {
          groupKey = key;
          listEl = h('ul', { class: 'trade-list' });
          body.append(h('section', { class: 'group' }, h('h3', { class: 'group-title' }, key ? formatDateLong(key) : '날짜 없음'), listEl));
        }
      } else if (!listEl) {
        listEl = h('ul', { class: 'trade-list' });
        body.append(listEl);
      }
      listEl.append(
        dividendRow(item, {
          ...(groupByDate ? { showDate: false } : {}),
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

const SERVER_FIELDS = { date: 'date', instrument: 'instrument', quantity: 'quantity', amount: 'amount', note: 'note' };
const ERROR_FIELDS = [
  ['수량', 'quantity'],
  ['금액', 'amount'],
  ['날짜', 'date'],
  ['종목', 'instrument'],
  ['메모', 'note'],
];

function fieldForError(err) {
  if (err.field && SERVER_FIELDS[err.field]) return SERVER_FIELDS[err.field];
  for (const [word, key] of ERROR_FIELDS) if (err.message.includes(word)) return key;
  return null;
}

/**
 * 배당금 입력(dividend 없음) 또는 고치기·지우기 시트.
 * defaults: {date, instrument}. onSaved(dividend), onDeleted(dividend).
 */
export function openDividendDialog({ dividend = null, defaults = {}, onSaved, onDeleted } = {}) {
  const editing = Boolean(dividend && dividend.id);
  const base = editing ? dividend : {};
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
    value: editing ? base.instrument || '' : defaults.instrument || '',
  });
  const qtyIn = numberInput(base.quantity);
  const amountIn = numberInput(base.amount);
  amountIn.required = true;
  const noteIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000, value: base.note || '' });

  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const deleteBtn = editing ? h('button', { type: 'button', class: 'btn btn-danger btn-block' }, '이 배당금 기록 지우기') : null;

  const fieldset = h(
    'fieldset',
    { class: 'fieldset' },
    fieldBox('date', '받은 날', dateIn),
    fieldBox('instrument', '종목', instIn, { extra: instrumentPickerButton({ input: instIn }) }),
    h(
      'div',
      { class: 'field-pair' },
      fieldBox('quantity', '수량(주, 선택)', qtyIn),
      fieldBox('amount', '받은 금액(원)', amountIn),
    ),
    fieldBox('note', '메모', noteIn),
  );
  const form = h(
    'form',
    { class: 'form sheet-form', novalidate: true },
    fieldset,
    formMsg,
    deleteBtn,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, saveBtn),
  );
  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, editing ? '배당금 고치기' : '배당금 입력');
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet trade-sheet dividend-sheet', 'aria-labelledby': titleId },
    h(
      'div',
      { class: 'sheet-head' },
      title,
      h('p', { class: 'hint' }, '실제로 받은 배당금을 적습니다. 배당금은 실현손익·매수·매도 합계에 더하지 않고 따로 모읍니다.'),
    ),
    form,
  );

  // ----- 오류 -----

  function setError(key, message) {
    const f = fields[key];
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
    const f = fields[key];
    if (!f) return;
    f.control.focus();
    f.control.scrollIntoView({ block: 'center' });
  }

  for (const [key, control, type] of [
    ['date', dateIn, 'change'],
    ['instrument', instIn, 'input'],
    ['quantity', qtyIn, 'input'],
    ['amount', amountIn, 'input'],
    ['note', noteIn, 'input'],
  ]) {
    control.addEventListener(type, () => {
      clearError(key);
      formMsg.textContent = '';
    });
  }

  // ----- 값 -----

  const digitsKey = (input) => input.value.replace(/[,\s]/g, '');
  const snapshot = () => JSON.stringify([dateIn.value, instIn.value.trim(), digitsKey(qtyIn), digitsKey(amountIn), noteIn.value]);

  /** 숫자로 읽을 수 없는 칸과 빈 필수 칸만 여기서 막는다. 그 밖의 규칙은 서버가 판단한다. */
  function collect() {
    const errors = [];
    if (!isValidYmd(dateIn.value)) errors.push(['date', '받은 날을 고르세요.']);
    const instrument = normalizeName(instIn.value);
    if (!instrument) errors.push(['instrument', '종목을 넣으세요.']);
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
    const quantity = read('quantity', qtyIn);
    const amount = read('amount', amountIn);
    if (amount === null && !errors.some(([key]) => key === 'amount')) errors.push(['amount', '받은 금액을 넣으세요.']);
    if (errors.length) return { errors };
    return { value: { date: dateIn.value, instrument, quantity, amount, note: noteIn.value } };
  }

  function setBusy(busy, label) {
    fieldset.disabled = busy;
    saveBtn.disabled = busy;
    cancelBtn.disabled = busy;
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
      message: '저장하지 않은 배당금 내용은 사라집니다.',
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
      for (const [key, message] of result.errors) setError(key, message);
      focusField(result.errors[0][0]);
      return;
    }
    let body = result.value;
    if (editing) {
      const patch = {};
      for (const [key, value] of Object.entries(body)) {
        const before = key === 'note' ? base.note || '' : base[key] ?? null;
        if (value !== before) patch[key] = value;
      }
      if (!Object.keys(patch).length) {
        formMsg.textContent = '바뀐 내용이 없습니다.';
        return;
      }
      body = patch;
    }
    saving = true;
    setBusy(true, '저장하는 중…');
    try {
      const saved = editing ? await api.patchDividend(base.id, body) : await api.createDividend(body);
      bumpData();
      close();
      toast(editing ? '배당금 기록을 고쳤습니다' : '배당금을 기록했습니다');
      if (onSaved) onSaved(saved);
    } catch (err) {
      saving = false;
      setBusy(false);
      showServerError(err);
    }
  });

  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (saving) return;
      const ok = await confirmDialog({
        title: '이 배당금 기록을 지울까요?',
        message: '지우면 되돌릴 수 없습니다.',
        confirmLabel: '지우기',
        danger: true,
      });
      if (!ok || saving) return;
      saving = true;
      setBusy(true, '지우는 중…');
      try {
        await api.deleteDividend(base.id);
        bumpData();
        close();
        toast('배당금 기록을 지웠습니다');
        if (onDeleted) onDeleted(base);
      } catch (err) {
        saving = false;
        setBusy(false);
        formMsg.textContent = err.message;
      }
    });
  }

  // 자판의 Enter: 다음 칸으로, 금액 칸에서는 저장.
  const order = [instIn, qtyIn, amountIn];
  for (const el of order) {
    el.setAttribute('enterkeyhint', el === amountIn ? 'done' : 'next');
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      const at = order.indexOf(el);
      if (at < order.length - 1) order[at + 1].focus();
      else if (form.requestSubmit) form.requestSubmit(saveBtn);
      else saveBtn.click();
    });
  }

  focusSheetStart(title, editing ? null : instIn);
  return close;
}
