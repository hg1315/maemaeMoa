// 증권사 기준으로 맞추기(0.24.0·0.24.5, 앱 제보 58·66): 증권사의 수량과 평균 단가 또는 원가를
// 그날의 기준점으로 적어 둔다. 보유 추정 카드와 종목 지도 상세가 이 한 통로(시트·맞춤 줄)를 함께 쓴다. 지난 거래는 바꾸지 않는다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, openModal, statusBadge, toast, vibrate } from './components.js';
import { formatWon, groupDigits, isNum } from './format.js';
import { isValidYmd, todayYmd } from './dates.js';

const UNSUPPORTED = '이 서버는 아직 증권사 기준 맞추기를 지원하지 않습니다. 서버를 0.24.0 이상으로 올리면 쓸 수 있습니다.';
const NUMBER_LIMIT = 10 ** 13;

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

/** 원가는 원 단위 정수만 받는다. */
export function parseBaselineCost(text) {
  const s = String(text ?? '').replace(/[\s,]/g, '').replace(/원$/, '');
  if (!s) return null;
  return /^\d+$/.test(s) ? Number(s) : NaN;
}

const priceText = (n) => {
  if (!isNum(n)) return '';
  const [whole, frac] = String(n).split('.');
  return frac ? `${groupDigits(Number(whole))}.${frac}` : groupDigits(n);
};

const roundPositiveRatio = (n, d) => Number((2n * n + d) / (2n * d));

/** 미리보기도 소수 오차 없이 반올림한다(예: 0.29원 × 50주 = 14.5원 → 15원). */
export function baselinePreview(quantity, amount, mode) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity >= NUMBER_LIMIT ||
      !isNum(amount) || amount < 0 || amount >= NUMBER_LIMIT) return null;
  const q = BigInt(quantity);
  if (mode === 'cost') {
    if (!Number.isSafeInteger(amount) || quantity === 0) return null;
    const c = BigInt(amount);
    return { avgPrice: roundPositiveRatio(c, q), inputPrice: roundPositiveRatio(c * 100n, q) / 100 };
  }
  const cents = BigInt(Math.round(amount * 100));
  if (q * cents >= BigInt(NUMBER_LIMIT) * 100n) return null;
  return { cost: roundPositiveRatio(q * cents, 100n) };
}

/** 시트: 날짜(기본 오늘)·수량과 평균 단가 또는 원가. 지금 추정 값을 미리 채운다. */
export function openBaselineSheet({ name, quantity = null, avgPrice = null, cost = null, mode = 'avg_price', onChanged } = {}) {
  const titleId = uid('dlg');
  let saving = false;
  let asking = false;
  let selected = mode === 'cost' ? 'cost' : 'avg_price';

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
  const costIn = h('input', { type: 'text', class: 'input num-input', inputmode: 'numeric', autocomplete: 'off', placeholder: '0', id: uid('hb') });
  costIn.value = isNum(cost) ? groupDigits(cost) : '';
  const costMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const costNote = h('p', { class: 'field-hint', role: 'status' });
  const avgNote = h('p', { class: 'field-hint', role: 'status' });
  const priceField = h('div', { class: 'field', 'data-field': 'avg_price' },
    h('label', { class: 'field-label', for: priceIn.id }, '평균 단가(원)'), priceIn, costNote, priceMsg);
  const costField = h('div', { class: 'field', 'data-field': 'cost' },
    h('label', { class: 'field-label', for: costIn.id }, '원가(매입금액, 원)'), costIn, avgNote, costMsg);
  const touched = { avg_price: false, cost: false };

  const paintCost = () => {
    const q = parseBaselineQuantity(qtyIn.value);
    const p = parseBaselinePrice(priceIn.value);
    const c = parseBaselineCost(costIn.value);
    const fromPrice = baselinePreview(q, p, 'avg_price');
    const fromCost = baselinePreview(q, c, 'cost');
    costNote.textContent = fromPrice ? `원가 ${formatWon(fromPrice.cost)}` : '';
    avgNote.textContent = fromCost ? `평균 단가 약 ${formatWon(fromCost.avgPrice)} · 원 단위 반올림` : '';
  };
  const modes = [['avg_price', '평균 단가'], ['cost', '원가(매입금액)']];
  const modeButtons = modes.map(([key, label]) => h('button', {
    type: 'button', class: 'seg-btn', 'aria-pressed': String(selected === key),
    onclick: () => {
      if (selected === key) return;
      const q = parseBaselineQuantity(qtyIn.value);
      const source = selected === 'cost' ? parseBaselineCost(costIn.value) : parseBaselinePrice(priceIn.value);
      const targetEmpty = !(key === 'cost' ? costIn.value : priceIn.value);
      const preview = baselinePreview(q, source, selected);
      if (!touched[key] && (touched[selected] || targetEmpty) && preview) {
        if (key === 'cost') costIn.value = groupDigits(preview.cost);
        else priceIn.value = priceText(preview.inputPrice);
      }
      selected = key;
      paintMode();
      paintCost();
    },
  }, label));
  const paintMode = () => {
    priceField.hidden = selected !== 'avg_price';
    costField.hidden = selected !== 'cost';
    priceIn.disabled = selected !== 'avg_price';
    costIn.disabled = selected !== 'cost';
    modeButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(modes[i][0] === selected)));
  };
  paintMode();
  qtyIn.addEventListener('input', () => {
    qtyMsg.textContent = '';
    paintCost();
  });
  priceIn.addEventListener('input', () => {
    touched.avg_price = true;
    priceMsg.textContent = '';
    paintCost();
  });
  costIn.addEventListener('input', () => {
    touched.cost = true;
    costMsg.textContent = '';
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
    h('div', { class: 'segmented segmented-fill seg-2', role: 'group', 'aria-label': '맞추기 입력 기준' }, modeButtons),
    priceField, costField,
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
      h('p', { class: 'hint' }, '증권사 앱의 보유 수량과 평균 단가 또는 원가(매입금액)를 적어 주세요. 그날부터 이 값으로 이어 계산하며 지난 거래는 바뀌지 않습니다.'),
    ),
    form,
  );
  paintCost();

  const snapshot = () => JSON.stringify([dateIn.value, qtyIn.value.replace(/[\s,]/g, ''), selected,
    priceIn.value.replace(/[\s,]/g, ''), costIn.value.replace(/[\s,]/g, '')]);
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
    costMsg.textContent = '';
    const day = dateIn.value;
    const q = parseBaselineQuantity(qtyIn.value);
    const costMode = selected === 'cost';
    const amountIn = costMode ? costIn : priceIn;
    const amountMsg = costMode ? costMsg : priceMsg;
    const label = costMode ? '원가' : '평균 단가';
    let p = costMode ? parseBaselineCost(costIn.value) : parseBaselinePrice(priceIn.value);
    if (q === 0 && p === null) p = 0;
    if (!isValidYmd(day)) dateMsg.textContent = '날짜를 고르세요.';
    if (q === null) qtyMsg.textContent = '증권사 앱의 보유 수량을 입력하세요.';
    else if (!isNum(q)) qtyMsg.textContent = '수량은 0 이상의 정수로 입력하세요.';
    else if (q >= NUMBER_LIMIT) qtyMsg.textContent = '보유 수량이 너무 큽니다.';
    if (p === null) amountMsg.textContent = `증권사 앱의 ${label}를 입력하세요.`;
    else if (!isNum(p)) amountMsg.textContent = costMode ? '원가는 0 이상의 정수로 입력하세요.' : '숫자만 넣으세요. 소수는 둘째 자리까지 됩니다.';
    else if (p >= NUMBER_LIMIT || (!costMode && q * p >= NUMBER_LIMIT)) amountMsg.textContent = `${label}가 너무 큽니다.`;
    else if (q > 0 && p === 0) amountMsg.textContent = `보유 수량이 있으면 ${label}를 입력하세요.`;
    else if (costMode && q === 0 && p !== 0) amountMsg.textContent = '보유 수량이 0이면 원가도 0으로 입력하세요.';
    const bad = [[dateMsg.textContent, dateIn], [qtyMsg.textContent, qtyIn], [amountMsg.textContent, amountIn]].find(([b]) => b);
    if (bad) {
      vibrate([15, 60, 15]);
      bad[1].focus();
      return;
    }
    saving = true;
    fieldset.disabled = true;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    saveBtn.textContent = '맞추는 중…';
    try {
      const saved = await api.putBaseline({ instrument: name, date: day, quantity: q, [selected]: p });
      bumpData();
      closeModal();
      toast('증권사 기준으로 맞췄습니다', { tone: 'success' });
      if (onChanged) onChanged(saved);
    } catch (err) {
      vibrate([15, 60, 15]);
      saving = false;
      fieldset.disabled = false;
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      saveBtn.textContent = '맞추기';
      const target = { date: dateMsg, quantity: qtyMsg, avg_price: priceMsg, cost: costMsg }[err.status === 422 ? err.field : ''];
      if (err.status === 404 || err.status === 405) formMsg.textContent = UNSUPPORTED;
      else if (target) target.textContent = err.message;
      else formMsg.textContent = err.message;
    }
  });
}

/** 보유 카드·지도 상세의 모든 맞추기 진입점. */
export function openHoldingBaseline(item, { mode = 'avg_price', onChanged } = {}) {
  return openBaselineSheet({ name: item.name, quantity: item.quantity, avgPrice: item.avg_price, cost: item.cost, mode, onChanged });
}

export function baselineCostRow(item, { onChanged, className = 'kv', label = '원가' } = {}) {
  return h('div', { class: `${className} holding-metric baseline-cost-row` }, h('dt', { class: 'kv-label' }, label),
    h('dd', { class: 'num' }, h('button', {
      type: 'button', class: 'baseline-cost-open', 'aria-label': `${item.name} 원가 수정`,
      onclick: () => openHoldingBaseline(item, { mode: 'cost', onChanged }),
    }, formatWon(isNum(item.cost) ? item.cost : null), h('span', { class: 'baseline-cost-edit' }, '수정'))));
}

/** 보유 항목 아래 한 줄: 맞춘 종목이면 "증권사 기준 맞춤 (날짜)"와 "맞춤 지우기", 그리고 "증권사 기준으로 맞추기". */
export function baselineRow(item, { onChanged } = {}) {
  const name = item && typeof item.name === 'string' ? item.name : '';
  if (!name) return null;
  const adjusted = isValidYmd(item.adjusted_at) ? item.adjusted_at : null;
  const open = () =>
    openHoldingBaseline(item, { onChanged });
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
      toast(err.status === 405 ? UNSUPPORTED : `맞춤을 지우지 못했습니다. ${err.message}`, { tone: 'error' });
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
