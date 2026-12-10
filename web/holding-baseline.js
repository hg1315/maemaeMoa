// 증권사 기준으로 맞추기(0.24.0, 앱 제보 58): 보유 추정이 증권사 앱과 다를 때, 증권사가 보여 주는 보유 수량·평균 단가를
// 그날의 기준점으로 적어 둔다. 보유 추정 카드와 종목 지도 상세가 이 한 통로(시트·맞춤 줄)를 함께 쓴다. 지난 거래는 바꾸지 않는다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, openModal, statusBadge, toast } from './components.js';
import { formatWon, groupDigits, isNum } from './format.js';
import { isValidYmd, todayYmd } from './dates.js';

const UNSUPPORTED = '이 서버는 아직 증권사 기준 맞추기를 지원하지 않습니다. 서버를 0.24.0 이상으로 올리면 쓸 수 있습니다.';

/** "1,234" → 1234. 빈칸은 null, 정수가 아니면 NaN. */
export function parseBaselineQuantity(text) {
  const s = String(text ?? '').replace(/[\s,]/g, '').replace(/주$/, '');
  if (!s) return null;
  return /^\d+$/.test(s) ? Number(s) : NaN;
}

/** "35,210.5" → 35210.5. 빈칸은 null, 소수 셋째 자리 이상·음수·글자는 NaN. */
export function parseBaselinePrice(text) {
  const s = String(text ?? '').replace(/[\s,]/g, '').replace(/원$/, '');
  if (!s) return null;
  return /^\d+(\.\d{1,2})?$/.test(s) ? Number(s) : NaN;
}

const priceText = (n) => {
  if (!isNum(n)) return '';
  const [whole, frac] = String(n).split('.');
  return frac ? `${groupDigits(Number(whole))}.${frac}` : groupDigits(n);
};

/** 시트: 날짜(기본 오늘)·보유 수량·평균 단가. 지금 추정 값을 미리 채운다. */
export function openBaselineSheet({ name, quantity = null, avgPrice = null, onChanged } = {}) {
  const titleId = uid('dlg');
  let saving = false;
  let asking = false;

  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, '증권사 기준으로 맞추기');
  const dateIn = h('input', { type: 'date', class: 'input', required: true, min: '1900-01-01', max: '9999-12-31', id: uid('hb') });
  dateIn.value = todayYmd();
  const dateMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const qtyIn = h('input', { type: 'text', class: 'input num-input', inputmode: 'numeric', autocomplete: 'off', placeholder: '0', id: uid('hb') });
  qtyIn.value = isNum(quantity) ? groupDigits(quantity) : '';
  const qtyMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const priceIn = h('input', { type: 'text', class: 'input num-input', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', id: uid('hb') });
  priceIn.value = isNum(avgPrice) && quantity > 0 ? priceText(avgPrice) : '';
  const priceMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const costNote = h('p', { class: 'field-hint', role: 'status' });

  const paintCost = () => {
    const q = parseBaselineQuantity(qtyIn.value);
    const p = parseBaselinePrice(priceIn.value);
    costNote.textContent = isNum(q) && isNum(p) ? `원가 ${formatWon(Math.round(q * p))}` : '';
  };
  qtyIn.addEventListener('input', () => {
    qtyMsg.textContent = '';
    paintCost();
  });
  priceIn.addEventListener('input', () => {
    priceMsg.textContent = '';
    paintCost();
  });
  dateIn.addEventListener('input', () => {
    dateMsg.textContent = '';
  });

  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '맞추기');
  const fieldset = h(
    'fieldset',
    { class: 'fieldset' },
    h('div', { class: 'field', 'data-field': 'date' }, h('label', { class: 'field-label', for: dateIn.id }, '날짜'), dateIn,
      h('p', { class: 'field-hint' }, '증권사 앱에서 확인한 날. 그날 거래까지 반영한 뒤 아래 값으로 맞춥니다.'), dateMsg),
    h('div', { class: 'field', 'data-field': 'quantity' }, h('label', { class: 'field-label', for: qtyIn.id }, '보유 수량(주)'), qtyIn, qtyMsg),
    h('div', { class: 'field', 'data-field': 'avg_price' }, h('label', { class: 'field-label', for: priceIn.id }, '평균 단가(원)'), priceIn, costNote, priceMsg),
  );
  const form = h(
    'form',
    { class: 'form sheet-form', novalidate: true },
    fieldset,
    formMsg,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, saveBtn),
  );
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet trade-sheet baseline-sheet', 'aria-labelledby': titleId },
    h(
      'div',
      { class: 'sheet-head' },
      title,
      h('p', { class: 'baseline-sheet-name' }, name),
      h('p', { class: 'hint' }, '증권사 앱의 보유 수량·평균 단가를 그대로 적으면 그날부터 이 값으로 이어 계산합니다. 지난 거래는 바뀌지 않습니다.'),
    ),
    form,
  );
  paintCost();

  const snapshot = () => JSON.stringify([dateIn.value, qtyIn.value.replace(/[\s,]/g, ''), priceIn.value.replace(/[\s,]/g, '')]);
  const initial = snapshot();
  const closeModal = openModal(dialog, {
    keepOpen: () => {
      if (saving) return true;
      if (snapshot() === initial) return false;
      setTimeout(requestClose, 0);
      return true;
    },
  });
  focusSheetStart(title, qtyIn);

  async function requestClose() {
    if (saving) return;
    if (snapshot() !== initial) {
      if (asking) return;
      asking = true;
      const ok = await confirmDialog({
        title: '입력한 내용을 버릴까요?',
        message: '맞추지 않은 내용은 사라집니다.',
        confirmLabel: '버리기',
        cancelLabel: '계속 입력',
        danger: true,
      });
      asking = false;
      if (!ok) return;
    }
    closeModal();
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
    formMsg.textContent = '';
    dateMsg.textContent = '';
    qtyMsg.textContent = '';
    priceMsg.textContent = '';
    const day = dateIn.value;
    const q = parseBaselineQuantity(qtyIn.value);
    let p = parseBaselinePrice(priceIn.value);
    if (q === 0 && p === null) p = 0;
    if (!isValidYmd(day)) dateMsg.textContent = '날짜를 고르세요.';
    if (q === null) qtyMsg.textContent = '증권사 앱의 보유 수량을 입력하세요.';
    else if (Number.isNaN(q)) qtyMsg.textContent = '수량은 0 이상의 정수로 입력하세요.';
    if (p === null) priceMsg.textContent = '증권사 앱의 평균 단가를 입력하세요.';
    else if (Number.isNaN(p)) priceMsg.textContent = '숫자만 넣으세요. 소수는 둘째 자리까지 됩니다.';
    else if (q > 0 && p === 0) priceMsg.textContent = '보유 수량이 있으면 평균 단가를 입력하세요.';
    const bad = [[!isValidYmd(day), dateIn], [!isNum(q), qtyIn], [!isNum(p) || (q > 0 && p === 0), priceIn]].find(([b]) => b);
    if (bad) {
      bad[1].focus();
      return;
    }
    saving = true;
    fieldset.disabled = true;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    saveBtn.textContent = '맞추는 중…';
    try {
      const saved = await api.putBaseline({ instrument: name, date: day, quantity: q, avg_price: p });
      bumpData();
      closeModal();
      toast('증권사 기준으로 맞췄습니다');
      if (onChanged) onChanged(saved);
    } catch (err) {
      saving = false;
      fieldset.disabled = false;
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      saveBtn.textContent = '맞추기';
      const target = { date: dateMsg, quantity: qtyMsg, avg_price: priceMsg }[err.status === 422 ? err.field : ''];
      if (err.status === 404 || err.status === 405) formMsg.textContent = UNSUPPORTED;
      else if (target) target.textContent = err.message;
      else formMsg.textContent = err.message;
    }
  });
}

/** 보유 항목 아래 한 줄: 맞춘 종목이면 "증권사 기준 맞춤 (날짜)"와 "맞춤 지우기", 그리고 "증권사 기준으로 맞추기". */
export function baselineRow(item, { onChanged } = {}) {
  const name = item && typeof item.name === 'string' ? item.name : '';
  if (!name) return null;
  const adjusted = isValidYmd(item.adjusted_at) ? item.adjusted_at : null;
  const open = () =>
    openBaselineSheet({ name, quantity: isNum(item.quantity) ? item.quantity : null, avgPrice: isNum(item.avg_price) ? item.avg_price : null, onChanged });
  const clear = async (event) => {
    const btn = event.currentTarget;
    const ok = await confirmDialog({
      title: '증권사 기준 맞춤을 지울까요?',
      message: `${name}의 ${adjusted} 맞춤을 지우면 기록된 거래로 다시 계산합니다.`,
      confirmLabel: '맞춤 지우기',
      danger: true,
    });
    if (!ok) return;
    btn.disabled = true;
    try {
      await api.deleteBaseline(name, adjusted);
      bumpData();
      toast('증권사 기준 맞춤을 지웠습니다');
      if (onChanged) onChanged(null);
    } catch (err) {
      btn.disabled = false;
      toast(err.status === 405 ? UNSUPPORTED : `맞춤을 지우지 못했습니다. ${err.message}`);
    }
  };
  return h(
    'div',
    { class: 'baseline-row' },
    adjusted
      ? h(
          'p',
          { class: 'baseline-badge' },
          statusBadge(`증권사 기준 맞춤 (${adjusted})`, { class: 'baseline-badge-text' }),
          h('button', { type: 'button', class: 'baseline-clear', 'aria-label': `${name} 증권사 기준 맞춤 지우기`, onclick: clear }, '맞춤 지우기'),
        )
      : null,
    h('button', { type: 'button', class: 'btn btn-small baseline-open', 'aria-label': `${name} 증권사 기준으로 맞추기`, onclick: open }, '증권사 기준으로 맞추기'),
  );
}
