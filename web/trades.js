// 거래 표시와 거래 추가·수정 창. 계약: docs/api-contract.md "거래와 대시보드".
// - 숫자는 캡처에 보인 값만 넣는다. 금액을 수량×단가로 채우지 않는다.
// - null은 '—'. 매수 거래의 실현손익은 항상 null.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { openModal } from './components.js';
import {
  NONE,
  TRADE_SIDE_LABEL,
  assetHash,
  formatPnl,
  formatShares,
  formatWon,
  groupDigits,
  isNum,
  normalizeName,
} from './format.js';
import { formatDateWeekday, isValidYmd, todayYmd } from './dates.js';

const MAX_ABS = 1e13;

/** 실현손익 글자(색과 부호). */
export function pnlNode(n, className = '') {
  const p = formatPnl(n);
  return h('span', { class: `num ${p.cls} ${className}`.trim() }, p.text);
}

function kv(label, valueNode) {
  return h('div', { class: 'kv' }, h('dt', null, label), h('dd', null, valueNode));
}

/**
 * 거래 한 건의 내용.
 * showDate·showInstrument: 날짜별·종목별 화면처럼 이미 정해진 값은 뺀다.
 */
export function tradeBody(trade, { showDate = true, showInstrument = true } = {}) {
  const head = [];
  if (showDate && isValidYmd(trade.date)) head.push(h('span', { class: 'trade-date' }, formatDateWeekday(trade.date)));
  if (showInstrument) {
    head.push(
      trade.instrument
        ? h('span', { class: 'trade-inst' }, trade.instrument)
        : h('span', { class: 'trade-inst is-missing' }, '종목 없음'),
    );
  }
  const badges = [];
  if (trade.status === 'needs_review') badges.push(h('span', { class: 'badge badge-warn' }, '확인 필요'));
  if (trade.source === 'auto') badges.push(h('span', { class: 'badge badge-info' }, '자동 인식'));

  const pairs = [
    kv('수량', formatShares(trade.quantity)),
    kv('단가', formatWon(trade.price)),
    kv('금액', formatWon(trade.amount)),
  ];
  if (trade.side === 'sell') pairs.push(kv('실현손익', pnlNode(trade.realized_pnl)));

  return h(
    'div',
    { class: 'trade-body' },
    h(
      'p',
      { class: 'trade-head' },
      h('span', { class: `side side-${trade.side === 'sell' ? 'sell' : 'buy'}` }, TRADE_SIDE_LABEL[trade.side] || NONE),
      head.length ? h('span', { class: 'trade-what' }, head) : null,
    ),
    badges.length ? h('p', { class: 'badge-row' }, badges) : null,
    h('dl', { class: 'trade-kv' }, pairs),
    trade.note ? h('p', { class: 'trade-note' }, trade.note) : null,
  );
}

function thumbFor(trade) {
  if (!trade.asset_id) return null;
  const img = h('img', {
    class: 'trade-thumb',
    src: `/api/assets/${encodeURIComponent(String(trade.asset_id))}/thumbnail`,
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    width: 48,
    height: 64,
  });
  img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
  return img;
}

/** 목록의 거래 한 줄. 근거 캡처가 있으면 썸네일과 함께 사진 상세로 간다. */
export function tradeItem(trade, opts = {}) {
  const thumb = opts.thumb ? thumbFor(trade) : null;
  const body = tradeBody(trade, opts);
  if (trade.asset_id && opts.link !== false) {
    return h(
      'li',
      { class: 'trade' },
      h('a', { class: `trade-link${thumb ? ' has-thumb' : ''}`, href: assetHash(trade.asset_id) }, thumb, body),
    );
  }
  return h('li', { class: 'trade' }, h('div', { class: `trade-link is-static${thumb ? ' has-thumb' : ''}` }, thumb, body));
}

// ---------- 추가·수정 창 ----------

function numberInput(value) {
  return h('input', {
    type: 'text',
    class: 'input num-input',
    inputmode: 'numeric',
    autocomplete: 'off',
    enterkeyhint: 'next',
    value: isNum(value) ? groupDigits(value) : '',
  });
}

/** '1,523,000' → 1523000, 빈 칸 → null. 잘못되면 {error}. */
function readInt(input, label, { min = 0 } = {}) {
  const raw = input.value.replace(/[,\s]/g, '');
  if (!raw) return { value: null };
  if (!/^\d+$/.test(raw)) return { error: `${label}에는 숫자만 넣으세요.` };
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value >= MAX_ABS) return { error: `${label}이(가) 너무 큽니다.` };
  if (value < min) return { error: `${label}은(는) ${min} 이상이어야 합니다.` };
  return { value };
}

function field(label, control, hint) {
  if (!control.id) control.id = uid('t');
  return h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', for: control.id }, label),
    control,
    hint ? h('p', { class: 'field-hint' }, hint) : null,
  );
}

/**
 * 거래 추가(trade 없음) 또는 수정 창.
 * assetId: 새 거래를 연결할 근거 캡처. defaults: {date, instrument, side}.
 * onSaved(trade)는 저장에 성공했을 때 부른다.
 */
export function openTradeDialog({ trade = null, assetId = null, defaults = {}, onSaved } = {}) {
  const editing = Boolean(trade);
  const base = trade || {};
  const titleId = uid('dlg');

  const dateIn = h('input', {
    type: 'date',
    class: 'input',
    min: '1900-01-01',
    max: '9999-12-31',
    value: base.date || defaults.date || todayYmd(),
  });
  const sideSel = h(
    'select',
    { class: 'input', value: base.side || defaults.side || 'buy' },
    h('option', { value: 'buy' }, '매수'),
    h('option', { value: 'sell' }, '매도'),
  );
  const instIn = h('input', {
    type: 'text',
    class: 'input',
    list: 'dl-instruments',
    maxlength: 60,
    autocomplete: 'off',
    autocapitalize: 'off',
    placeholder: '캡처에 종목명이 없으면 비워 두세요',
    value: editing ? base.instrument || '' : defaults.instrument || '',
  });
  const qtyIn = numberInput(base.quantity);
  const priceIn = numberInput(base.price);
  const amountIn = numberInput(base.amount);
  const pnl = isNum(base.realized_pnl) ? base.realized_pnl : null;
  const pnlSign = h(
    'select',
    { class: 'input', value: pnl !== null && pnl < 0 ? 'minus' : 'plus', 'aria-label': '이익 또는 손실' },
    h('option', { value: 'plus' }, '이익 (+)'),
    h('option', { value: 'minus' }, '손실 (-)'),
  );
  const pnlIn = numberInput(pnl === null ? null : Math.abs(pnl));
  if (!pnlIn.id) pnlIn.id = uid('t');
  const noteIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000, value: base.note || '' });

  const pnlField = h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', for: pnlIn.id }, '실현손익(원)'),
    h('div', { class: 'pnl-input' }, pnlSign, pnlIn),
    h('p', { class: 'field-hint' }, '매도 캡처에 실현손익이 보일 때만 넣으세요.'),
  );
  const syncSide = () => {
    pnlField.hidden = sideSel.value !== 'sell';
  };
  sideSel.addEventListener('change', syncSide);
  syncSide();

  const msg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const fields = h(
    'fieldset',
    { class: 'fieldset' },
    h('div', { class: 'field-pair' }, field('날짜', dateIn), field('매수/매도', sideSel)),
    field('종목', instIn),
    h('p', { class: 'hint' }, '캡처에 보이는 값만 넣으세요. 금액을 수량×단가로 계산해 채우지 않습니다. 모르는 칸은 비워 두면 —로 표시됩니다.'),
    h('div', { class: 'field-pair' }, field('수량(주)', qtyIn), field('단가(원)', priceIn)),
    field('금액(원)', amountIn),
    pnlField,
    field('메모', noteIn),
  );
  const form = h(
    'form',
    { class: 'form', novalidate: true },
    fields,
    msg,
    h('div', { class: 'dialog-actions' }, cancelBtn, saveBtn),
  );
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet', 'aria-labelledby': titleId },
    h('h2', { class: 'dialog-title', id: titleId }, editing ? '거래 수정' : '거래 추가'),
    form,
  );

  const close = openModal(dialog);
  cancelBtn.addEventListener('click', () => close());

  function collect() {
    if (!isValidYmd(dateIn.value)) return { error: '날짜를 고르세요.' };
    const side = sideSel.value === 'sell' ? 'sell' : 'buy';
    const quantity = readInt(qtyIn, '수량', { min: 1 });
    const price = readInt(priceIn, '단가');
    const amount = readInt(amountIn, '금액');
    for (const r of [quantity, price, amount]) if (r.error) return r;
    let realized = null;
    if (side === 'sell') {
      const r = readInt(pnlIn, '실현손익');
      if (r.error) return r;
      realized = r.value === null ? null : pnlSign.value === 'minus' ? -r.value : r.value;
    }
    const instrument = normalizeName(instIn.value);
    return {
      value: {
        date: dateIn.value,
        side,
        instrument: instrument || null,
        quantity: quantity.value,
        price: price.value,
        amount: amount.value,
        realized_pnl: realized,
        note: noteIn.value,
      },
    };
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fields.disabled) return;
    msg.textContent = '';
    const result = collect();
    if (result.error) {
      msg.textContent = result.error;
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
        msg.textContent = '바뀐 내용이 없습니다.';
        return;
      }
      body = patch;
    } else if (assetId) {
      body = { ...body, asset_id: assetId };
    }
    fields.disabled = true;
    saveBtn.disabled = true;
    try {
      const saved = editing ? await api.patchTrade(base.id, body) : await api.createTrade(body);
      bumpData();
      close();
      if (onSaved) onSaved(saved);
    } catch (err) {
      msg.textContent = err.message;
      fields.disabled = false;
      saveBtn.disabled = false;
    }
  });

  (editing ? qtyIn : dateIn).focus();
  return close;
}
