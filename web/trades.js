// 거래 표시, 거래 목록(더 보기), 거래 입력·수정 시트. 계약: docs/api-contract.md "거래와 대시보드".
// - 숫자는 캡처에 보인 값만 넣는다. 금액을 수량×단가로 자동으로 채우지 않는다(사용자가 버튼을 눌러야 채운다).
// - null은 '—'. 매수 거래의 실현손익은 항상 null(넣으면 서버가 422로 거절하고, 그 문장을 칸 옆에 보여 준다).

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData, getHoldings } from './state.js';
import { confirmDialog, focusSheetStart, instrumentPickerButton, listEditor, navigate, openModal, statusBadge, toast, vibrate } from './components.js';
import {
  NONE,
  TRADE_SIDE_LABEL,
  assetHash,
  foldName,
  formatPnl,
  pnlWithRate,
  tradeReturnRate,
  pnlFromRate,
  formatShares,
  formatWon,
  groupDigits,
  isNum,
  normalizeName,
  originalUrl,
  assetName,
} from './format.js';
import { formatDateLong, formatDateWeekday, isValidYmd, todayYmd } from './dates.js';

const MAX_ABS = 1e13;
const MAX_LIMIT = 500;

/** 실현손익 글자(색과 부호). */
export function pnlNode(n, className = '', rate = null) {
  const p = pnlWithRate(n, rate);
  return h('span', { class: `num ${p.cls} ${className}`.trim() }, p.text);
}

// ---------- 거래 한 줄 ----------

/**
 * 거래 한 건의 내용(가운데 글과 오른쪽 숫자). 버튼 안에도 들어가므로 span만 쓴다.
 * 배치는 늘 같다: 첫 줄 종목, 둘째 줄 '날짜 · 매수/매도 수량 · 단가', 오른쪽에 금액(매도는 실현손익).
 * showDate·showInstrument: 날짜별·종목별 화면처럼 이미 정해진 값은 뺀다.
 */
export function tradeBody(trade, { showDate = true, showInstrument = true } = {}) {
  const side = TRADE_SIDE_LABEL[trade.side] || NONE;
  const qty = isNum(trade.quantity) ? formatShares(trade.quantity) : '수량 —';
  const title = showInstrument
    ? trade.instrument
      ? h('span', { class: 'trade-inst' }, trade.instrument)
      : h('span', { class: 'trade-inst is-missing' }, '종목 없음')
    : h('span', { class: 'trade-inst' }, `${side} ${qty}`);
  const line = [];
  if (showDate && isValidYmd(trade.date)) line.push(formatDateWeekday(trade.date));
  if (showInstrument) line.push(`${side} ${qty}`);
  line.push(`단가 ${formatWon(trade.price)}`);

  const badges = [];
  if (trade.status === 'needs_review') badges.push(h('span', { class: 'badge badge-warn' }, '확인 전'));
  if (hasConflict(trade)) badges.push(h('span', { class: 'badge badge-warn' }, '값이 다른 같은 날 거래 있음'));
  if (trade.source === 'auto') badges.push(statusBadge('자동 인식'));
  // 같은 거래가 여러 캡처에 찍혀 있으면(두 번 세지 않고 근거만 덧붙임) 장수를 보인다.
  const evidence = evidenceCount(trade);
  if (evidence > 1) badges.push(h('span', { class: 'badge' }, `캡처 ${evidence}장`));
  const tags = Array.isArray(trade.tags) ? trade.tags.filter((t) => typeof t === 'string' && t) : [];
  const marks = [...badges, ...tags.map((t) => h('span', { class: 'pill' }, `#${t}`))];

  const body = h(
    'span',
    { class: 'trade-body' },
    title,
    h(
      'span',
      { class: 'trade-line' },
      // '·'는 앞 조각에 붙여 줄 머리에 오지 않게 한다.
      line.flatMap((part, i) => [i ? ' ' : null, h('span', { class: 'line-seg' }, i < line.length - 1 ? `${part} ·` : part)]),
    ),
    marks.length ? h('span', { class: 'pill-row' }, marks) : null,
    trade.note ? h('span', { class: 'trade-note' }, trade.note) : null,
  );
  const end =
    trade.side === 'sell'
      ? h(
          'span',
          { class: 'trade-end' },
          h('span', { class: 'trade-amount' }, pnlNode(trade.realized_pnl, '', trade.return_rate)),
          h('span', { class: 'trade-amount-sub' }, `금액 ${formatWon(trade.amount)}`),
        )
      : h(
          'span',
          { class: 'trade-end' },
          h('span', { class: 'trade-amount num' }, formatWon(trade.amount)),
          h('span', { class: 'trade-amount-sub' }, '매수 금액'),
        );
  return { body, end };
}
/** 근거 캡처 수(asset_ids가 없는 예전 서버는 asset_id 하나). */
export function evidenceCount(trade) {
  if (Array.isArray(trade.asset_ids)) return trade.asset_ids.filter((id) => typeof id === 'string' && id).length;
  return trade.asset_id ? 1 : 0;
}

/** 같은 날 같은 종목에 값이 다른 거래와 겹쳐 사용자가 골라야 하는 거래인가. */
export function hasConflict(trade) {
  return trade.conflict_with !== null && trade.conflict_with !== undefined && trade.conflict_with !== '';
}

/**
 * 확인 전 거래 한 건을 확인한다. 화면을 먼저 바꾸고(단추 → '확인함', '확인 전' 표시 지움) 서버에 보낸다.
 * 실패하면 되돌리고 그 자리에 이유를 쓴다.
 */
function confirmTradeButton(trade, onDone) {
  const msg = h('span', { class: 'form-msg is-error', role: 'alert' });
  const btn = h('button', { type: 'button', class: 'btn btn-small btn-primary' }, '확인');
  const doneNote = h('span', { class: 'done-note', hidden: true }, '확인함');
  btn.addEventListener('click', async () => {
    const li = btn.closest('li');
    const badge = li ? [...li.querySelectorAll('.badge-warn')].find((b) => b.textContent === '확인 전') : null;
    btn.hidden = true;
    doneNote.hidden = false;
    if (badge) badge.hidden = true;
    msg.textContent = '';
    vibrate(15);
    try {
      await api.confirmTrades({ ids: [trade.id] });
      bumpData();
      if (onDone) onDone(trade);
    } catch (err) {
      btn.hidden = false;
      vibrate([15, 60, 15]);
      doneNote.hidden = true;
      if (badge) badge.hidden = false;
      msg.textContent = `확인하지 못해 되돌렸습니다. ${err.message}`;
    }
  });
  return h('span', { class: 'confirm-box' }, btn, doneNote, msg);
}

/**
 * 목록의 거래 한 줄.
 * - 맨 앞은 늘 매수/매도 동그라미다. 자동 인식이든 직접 입력이든, 근거 캡처가 있든 없든 같다(계약 "최근 거래", 앱 제보 1).
 * - 줄에는 캡처 썸네일을 두지 않는다. 자동 인식이든 직접 입력이든, 고친 거래든 같다(계약 "최근 거래", 0.12.1 사용자 결정).
 *   근거 캡처는 줄을 눌러 여는 수정 시트의 '근거 캡처 보기'와 그날·그 종목의 사진 목록에서 본다. '자동 인식' 표시는 그대로.
 * - 줄을 누르면 onEdit(trade)(수정 시트). onEdit가 없으면 누를 수 없는 줄.
 * - confirmable: 확인 전이면 '확인' 단추. onConfirmed(trade)를 부른다.
 */
export function tradeRow(trade, opts = {}) {
  const { showDate = true, showInstrument = true, onEdit, confirmable = false, onConfirmed } = opts;
  const { body, end } = tradeBody(trade, { showDate, showInstrument });
  const avatar = h('span', { class: `trade-avatar side-${trade.side === 'sell' ? 'sell' : 'buy'}`, 'aria-hidden': 'true' }, TRADE_SIDE_LABEL[trade.side] || NONE);
  const cls = 'trade-main has-avatar';
  const main = onEdit
    ? h('button', { type: 'button', class: cls, onclick: () => onEdit(trade) }, avatar, body, end)
    : h('div', { class: `${cls} is-static` }, avatar, body, end);
  const li = h('li', { class: 'trade', 'data-trade-id': trade.id }, main);
  if (confirmable && trade.status === 'needs_review') {
    li.append(h('div', { class: 'trade-actions' }, confirmTradeButton(trade, onConfirmed)));
  }
  return li;
}

// ---------- 거래 목록 ----------

/**
 * GET /api/trades 결과를 pageSize씩 붙이는 목록.
 * groupByDate: 날짜 제목 아래에 묶는다(서버 정렬: 날짜 내림차순).
 * rowOpts: tradeRow 옵션. 줄을 누르면 수정 시트가 열리고, 고치거나 지우거나 확인하면 목록을 다시 읽는다.
 * onFirst(total, items): 처음 읽었을 때와 다시 읽을 때마다 부른다. onChange(): 거래가 바뀐 뒤 부른다.
 */
export function tradePager({ query, pageSize = 50, groupByDate = false, rowOpts = {}, renderEmpty, onFirst, onChange, onError }) {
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

  function rowFor(trade) {
    return tradeRow(trade, {
      // 날짜 제목 아래에 묶으면 줄마다 날짜를 되풀이하지 않는다.
      ...(groupByDate ? { showDate: false } : {}),
      ...rowOpts,
      onEdit: (t) => openTradeDialog({ trade: t, onSaved: changed, onDeleted: changed }),
      onConfirmed: changed,
    });
  }

  function resetBody() {
    body.replaceChildren();
    listEl = null;
    groupKey = null;
  }

  function append(list) {
    for (const trade of list) {
      if (groupByDate) {
        const key = isValidYmd(trade.date) ? trade.date : '';
        if (!listEl || key !== groupKey) {
          groupKey = key;
          listEl = h('ul', { class: 'trade-list' });
          body.append(
            h('section', { class: 'group' }, h('h3', { class: 'group-title' }, key ? formatDateLong(key) : '날짜 없음'), listEl),
          );
        }
      } else if (!listEl) {
        listEl = h('ul', { class: 'trade-list' });
        body.append(listEl);
      }
      listEl.append(rowFor(trade));
    }
  }

  function renderMore() {
    const remaining = total === null ? 0 : Math.max(0, total - items.length);
    moreBtn.hidden = remaining <= 0;
    moreBtn.textContent = `더 보기 (남은 ${groupDigits(remaining)}건)`;
  }

  async function fetchPage(limit, offset) {
    const res = await api.listTrades({ ...query, limit, offset });
    return {
      list: Array.isArray(res.items) ? res.items : [],
      count: typeof res.total === 'number' ? res.total : null,
    };
  }

  /** 처음부터 다시 읽는다. 이미 펼친 만큼(최대 500건)은 그대로 보이게 한다. */
  async function refresh() {
    token += 1;
    const mine = token;
    lastAction = 'refresh';
    retryBtn.hidden = true;
    const limit = Math.min(MAX_LIMIT, Math.max(pageSize, items.length));
    if (!items.length) status.textContent = '불러오는 중…';
    try {
      const { list, count } = await fetchPage(limit, 0);
      if (mine !== token) return;
      items = list;
      total = count;
      status.textContent = '';
      resetBody();
      if (!items.length) body.append(renderEmpty ? renderEmpty() : h('p', { class: 'empty' }, '거래가 없습니다.'));
      else append(items);
      renderMore();
      if (onFirst) onFirst(total, items);
    } catch (err) {
      if (mine !== token) return;
      status.textContent = `거래를 불러오지 못했습니다. ${err.message}`;
      if (onError) onError(err);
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
        status.textContent = `거래를 더 불러오지 못했습니다. ${err.message}`;
        retryBtn.hidden = false;
      }
    } finally {
      busy = false;
      moreBtn.disabled = false;
    }
  }

  moreBtn.addEventListener('click', more);
  retryBtn.addEventListener('click', () => (lastAction === 'more' ? more() : refresh()));

  return { el, load: refresh, refresh, items: () => items };
}

// ---------- 입력·수정 시트 ----------

/** '1,523,000' / '1523000원' → 1523000, 빈 칸 → null, 숫자가 아니면 NaN. */
export function parseDigits(text) {
  const raw = String(text).replace(/[,\s]/g, '').replace(/[원주]$/, '');
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return Number.NaN;
  return Number(raw);
}

export function numberInput(value, label) {
  const input = h('input', {
    type: 'text',
    class: 'input num-input',
    inputmode: 'numeric',
    autocomplete: 'off',
    enterkeyhint: 'next',
    'aria-label': label,
    value: isNum(value) ? groupDigits(value) : '',
  });
  // 입력하는 동안 천 단위 쉼표를 넣는다. 커서는 같은 숫자 뒤에 둔다. 숫자·쉼표가 아닌 글자가 있으면 그대로 둔다(저장할 때 알린다).
  input.addEventListener('input', (event) => {
    if (event.isComposing) return;
    const value = input.value;
    if (!/^[\d,\s]*$/.test(value)) return;
    const caret = input.selectionStart ?? value.length;
    const before = value.slice(0, caret).replace(/\D/g, '').length;
    const digits = value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    const formatted = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (formatted === value) return;
    input.value = formatted;
    let pos = 0;
    let seen = 0;
    while (pos < formatted.length && seen < before) {
      if (/\d/.test(formatted[pos])) seen += 1;
      pos += 1;
    }
    try {
      input.setSelectionRange(pos, pos);
    } catch {
      // 커서를 옮길 수 없는 칸이면 그대로 둔다.
    }
  });
  input.addEventListener('blur', () => {
    const n = parseDigits(input.value);
    if (n !== null && Number.isSafeInteger(n)) input.value = groupDigits(n);
  });
  return input;
}

// 서버가 422에 준 field(필드 이름) → 칸.
const SERVER_FIELDS = {
  date: 'date',
  side: 'side',
  instrument: 'instrument',
  quantity: 'quantity',
  price: 'price',
  amount: 'amount',
  realized_pnl: 'pnl',
  tags: 'tags',
  note: 'note',
};

// field가 없을 때: 서버 오류 문장 → 칸. 매수 거래에 실현손익을 넣었다는 문장에는 '매수'도 들어 있으므로 실현손익을 먼저 본다.
const ERROR_FIELDS = [
  ['태그', 'tags'],
  ['실현손익', 'pnl'],
  ['수량', 'quantity'],
  ['단가', 'price'],
  ['금액', 'amount'],
  ['날짜', 'date'],
  ['종목', 'instrument'],
  ['메모', 'note'],
  ['매수·매도', 'side'],
];

function fieldForError(err) {
  if (err.field && SERVER_FIELDS[err.field]) return SERVER_FIELDS[err.field];
  for (const [word, key] of ERROR_FIELDS) if (err.message.includes(word)) return key;
  return null;
}

const TAG_FORBIDDEN = /[,;\r\n]/;

/** 거래 태그 칸: 최대 10개, 각 1~20자, 쉼표·세미콜론·줄바꿈 불가(계약). */
function tagEditor(values) {
  return listEditor({
    kind: 'text',
    label: '태그',
    values,
    max: 10,
    maxLength: 20,
    datalist: 'dl-trade-tags',
    placeholder: '예: 분할매수',
    validate: (name) => (TAG_FORBIDDEN.test(name) ? '태그에는 쉼표(,)나 세미콜론(;)을 넣을 수 없습니다.' : null),
  });
}

/** 정수 반올림 나눗셈(0.5는 위로). a, b는 0 이상. */
function roundDiv(a, b) {
  return (2n * a + b) / (2n * b);
}

/**
 * 거래 입력(trade 없음) 또는 수정 시트.
 * assetId: 새 거래를 연결할 근거 캡처. defaults: {date, instrument, side}.
 * onSaved(trade): 저장했을 때. onDeleted(trade): 지웠을 때.
 */
export function openTradeDialog({ trade = null, assetId = null, asset = null, defaults = {}, onSaved, onDeleted } = {}) {
  const editing = Boolean(trade && trade.id);
  const base = editing ? trade : {};
  const titleId = uid('dlg');
  let side = editing ? base.side : defaults.side === 'sell' || defaults.side === 'buy'
    ? defaults.side : asset ? null : 'buy';
  let saving = false;
  let asking = false;

  const fields = {}; // key → {control, msg}

  function fieldBox(key, label, control, { hint = null, extra = null, labelEl = null } = {}) {
    if (!control.id) control.id = uid('t');
    const msg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
    const hintEl = hint ? h('p', { class: 'field-hint', id: uid('hint') }, hint) : null;
    const target = control.matches('input, select, textarea') ? control : control.querySelector('input, select, textarea, button');
    if (target) target.setAttribute('aria-describedby', [msg.id, hintEl ? hintEl.id : null].filter(Boolean).join(' '));
    fields[key] = { control: target || control, msg };
    return h(
      'div',
      { class: 'field', 'data-field': key },
      labelEl || h('label', { class: 'field-label', for: control.id }, label),
      control,
      extra,
      hintEl,
      msg,
    );
  }

  // 날짜
  const dateIn = h('input', {
    type: 'date',
    class: 'input',
    required: true,
    min: '1900-01-01',
    max: '9999-12-31',
    value: editing ? base.date : isValidYmd(defaults.date) ? defaults.date : asset ? '' : todayYmd(),
  });

  // 매수/매도
  const sideLabelId = uid('lbl');
  const buyBtn = h('button', { type: 'button', class: 'seg-btn side-pick side-pick-buy' }, '매수');
  const sellBtn = h('button', { type: 'button', class: 'seg-btn side-pick side-pick-sell' }, '매도');
  const sideGroup = h('div', { class: 'segmented segmented-fill side-seg', role: 'group', 'aria-labelledby': sideLabelId }, buyBtn, sellBtn);

  // 종목
  const instIn = h('input', {
    type: 'text',
    class: 'input',
    list: 'dl-instruments',
    maxlength: 60,
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'next',
    placeholder: '종목 이름 (없으면 비워 두기)',
    value: editing ? base.instrument || '' : defaults.instrument || '',
  });

  // 수량·단가·금액
  const qtyIn = numberInput(base.quantity);
  const priceIn = numberInput(base.price);
  const amountIn = numberInput(base.amount);
  const fillBtn = h('button', { type: 'button', class: 'btn btn-small fill-btn', hidden: true });
  let fillValue = null;

  // 실현손익(매도만)
  const pnl = isNum(base.realized_pnl) ? base.realized_pnl : null;
  const pnlSign = h(
    'select',
    { class: 'input', value: pnl !== null && pnl < 0 ? 'minus' : 'plus', 'aria-label': '이익 또는 손실' },
    h('option', { value: 'plus' }, '이익 (+)'),
    h('option', { value: 'minus' }, '손실 (-)'),
  );
  const pnlIn = numberInput(pnl === null ? null : Math.abs(pnl));
  pnlIn.id = uid('t');
  const pnlHint = h('p', { class: 'field-hint' });
  const ratePreview = h('p', { class: 'field-hint pnl-rate-preview num', id: uid('rate-preview'), role: 'status' });
  const rateIn = h('input', {
    type: 'text', class: 'input', inputmode: 'decimal', maxlength: 24, autocomplete: 'off',
    placeholder: '예: 3.74 또는 -3.74', enterkeyhint: 'done',
  });
  const rateField = fieldBox('rate', '수익률로 손익 입력(%)', rateIn, {
    hint: '금액을 먼저 넣어 주세요. 손익을 직접 고치면 이 칸은 비워집니다.',
  });

  // 메모·태그
  const noteIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000, value: base.note || '' });
  const baseTags = Array.isArray(base.tags) ? base.tags.filter((t) => typeof t === 'string') : [];
  const startTags = editing ? baseTags : Array.isArray(defaults.tags) ? defaults.tags.filter((t) => typeof t === 'string') : [];
  const tags = tagEditor(startTags);
  const tagInput = tags.el.querySelector('input');
  fields.tags = { control: tagInput, msg: tags.el.querySelector('.field-msg') };

  // 예상 손익(매도): 보유 추정이 complete일 때만, 눌러야 채운다.
  const estBtn = h('button', { type: 'button', class: 'btn btn-small fill-btn', hidden: true });
  const estHint = h(
    'p',
    { class: 'field-hint', hidden: true },
    '기록된 거래로 계산한 추정입니다. 수수료·세금은 빠져 있으니 캡처에 실현손익이 보이면 그 값을 넣으세요.',
  );
  let estValue = null;

  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const deleteBtn = editing ? h('button', { type: 'button', class: 'btn btn-danger btn-block' }, '이 거래 삭제') : null;

  const pnlField = fieldBox('pnl', '실현손익(원)', h('div', { class: 'pnl-input' }, pnlSign, pnlIn), {
    labelEl: h('label', { class: 'field-label', for: pnlIn.id }, '실현손익(원)'),
    extra: [ratePreview, rateField, estBtn, estHint, pnlHint],
  });
  // fieldBox가 고른 첫 입력은 부호 선택이므로, 오류 칸은 숫자 칸으로 바꾼다.
  fields.pnl.control = pnlIn;
  pnlIn.setAttribute('aria-describedby', `${fields.pnl.msg.id} ${ratePreview.id}`);

  const evidence = [];
  if (editing && base.asset_id) {
    const link = h('a', { class: 'btn btn-small', href: assetHash(base.asset_id) }, '근거 캡처 보기');
    link.addEventListener('click', async (event) => {
      if (!isDirty()) return;
      event.preventDefault();
      if (await askDiscard()) {
        close();
        navigate(assetHash(base.asset_id));
      }
    });
    evidence.push(link);
  }
  const badges = [];
  if (editing && base.status === 'needs_review') badges.push(h('span', { class: 'badge badge-warn' }, '확인 전'));
  if (editing && base.source === 'auto') badges.push(statusBadge('자동 인식'));
  const photoDates = asset && Array.isArray(asset.dates) ? asset.dates.filter(isValidYmd) : [];
  const photoDateChoices = asset && !editing && photoDates.length > 1
    ? h('div', { class: 'trade-photo-dates', 'aria-label': '사진의 기록 날짜' }, photoDates.map((date) =>
      h('button', { type: 'button', class: 'btn', onclick: () => {
        dateIn.value = date;
        dateIn.dispatchEvent(new Event('change', { bubbles: true }));
      } }, formatDateWeekday(date)))) : null;
  const photoMsg = h('p', { class: 'hint', role: 'status' });
  const photo = asset ? h('img', { class: 'instrument-preview', src: originalUrl(asset), alt: `${assetName(asset)} 근거 사진` }) : null;
  if (photo) photo.addEventListener('error', () => { photoMsg.textContent = '근거 사진을 불러오지 못했습니다. 입력한 내용은 유지됩니다.'; });

  const fieldset = h(
    'fieldset',
    { class: 'fieldset' },
    h(
      'div',
      { class: 'field-pair' },
      fieldBox('date', '날짜', dateIn),
      fieldBox('side', '매수/매도', sideGroup, { labelEl: h('p', { class: 'field-label', id: sideLabelId }, '매수/매도') }),
    ),
    photoDateChoices,
    fieldBox('instrument', '종목', instIn, { extra: instrumentPickerButton({ input: instIn }) }),
    h('div', { class: 'field-pair' }, fieldBox('quantity', '수량(주)', qtyIn), fieldBox('price', '단가(원)', priceIn)),
    fieldBox('amount', '금액(원)', amountIn, {
      extra: fillBtn,
      hint: '캡처에 보이는 체결 금액을 넣으세요. 수수료·세금 때문에 수량×단가와 다를 수 있어 저절로 채우지 않습니다.',
    }),
    pnlField,
    tags.el,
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
  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, editing ? '거래 수정' : '거래 입력');
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet trade-sheet', 'aria-labelledby': titleId },
    h(
      'div',
      { class: 'sheet-head' },
      title,
      badges.length || evidence.length ? h('div', { class: 'sheet-meta' }, badges, evidence) : null,
      editing ? null : h('p', { class: 'hint' }, '캡처에 보이는 값만 넣고, 모르는 칸은 비워 두세요. 빈 칸은 —로 보입니다.'),
    ),
    photo ? h('div', { class: 'instrument-preview-frame' }, photo) : null,
    photo ? photoMsg : null,
    asset && !editing ? h('p', { class: 'hint' }, photoDates.length
      ? '사진의 기록 날짜를 기본으로 넣었습니다. 거래 날짜가 다르면 고쳐 주세요.'
      : '사진의 기록 날짜가 없습니다. 거래 날짜를 직접 골라 주세요.') : null,
    form,
  );

  // ----- 상태 -----

  function syncSide() {
    buyBtn.setAttribute('aria-pressed', String(side === 'buy'));
    sellBtn.setAttribute('aria-pressed', String(side === 'sell'));
    const hasPnl = pnlIn.value.trim() !== '';
    pnlField.hidden = side !== 'sell' && !hasPnl;
    pnlHint.textContent =
      side === 'sell' ? '캡처의 손익을 넣거나 수익률로 채우세요.' : '매수 거래에는 실현손익을 넣지 않습니다. 칸을 비우거나 매도로 바꾸세요.';
    pnlHint.classList.toggle('is-warn', side !== 'sell');
    rateField.hidden = side !== 'sell';
    ratePreview.hidden = side !== 'sell';
    if (side === 'sell' && rateIn.value.trim()) applyRateInput();
    else updateRatePreview();
    scheduleEstimate();
  }

  function updateRatePreview() {
    const amount = parseDigits(amountIn.value);
    const absolute = parseDigits(pnlIn.value);
    const value = Number.isSafeInteger(absolute) ? (pnlSign.value === 'minus' ? -absolute : absolute) : null;
    const rate = tradeReturnRate(amount, value);
    const preview = pnlWithRate(value, rate);
    ratePreview.className = `field-hint pnl-rate-preview num ${rate === null ? '' : preview.cls}`.trim();
    ratePreview.textContent = rate === null ? '수익률 — · 금액과 손익을 입력해 주세요.' : preview.text;
  }

  function clearRateInput() {
    rateIn.value = '';
    clearError('rate');
  }

  function rateInputError() {
    if (side !== 'sell' || !rateIn.value.trim()) return '';
    const amount = parseDigits(amountIn.value);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount >= MAX_ABS) return '금액을 0원보다 크고 10조원 미만으로 먼저 입력하세요.';
    if (pnlFromRate(amount, rateIn.value) === null) return '수익률은 -100%보다 큰 숫자로 소수 6자리까지 입력하세요. 계산한 손익과 기준금액도 유효해야 합니다.';
    return '';
  }

  function applyRateInput() {
    clearError('rate');
    const error = rateInputError();
    if (error) setError('rate', error);
    else if (side === 'sell' && rateIn.value.trim()) {
      const value = pnlFromRate(parseDigits(amountIn.value), rateIn.value);
      pnlSign.value = value < 0 ? 'minus' : 'plus';
      pnlIn.value = groupDigits(Math.abs(value));
      clearError('pnl');
      hideEstimate();
    }
    updateRatePreview();
  }

  rateIn.addEventListener('input', () => {
    formMsg.textContent = '';
    applyRateInput();
  });

  function setSide(next) {
    if (side === next || saving) return;
    side = next;
    clearError('side');
    syncSide();
  }

  // 예상 손익: 그날까지의 보유 추정(/api/holdings?as_of=)이 그 종목에 complete일 때만.
  let estToken = 0;
  let estTimer = null;

  function hideEstimate() {
    estValue = null;
    estBtn.hidden = true;
    estHint.hidden = true;
  }

  function scheduleEstimate() {
    clearTimeout(estTimer);
    estToken += 1;
    hideEstimate();
    estTimer = setTimeout(updateEstimate, 250);
  }

  async function updateEstimate() {
    const token = estToken;
    if (side !== 'sell') return;
    const name = normalizeName(instIn.value);
    const date = dateIn.value;
    const q = parseDigits(qtyIn.value);
    if (!name || !isValidYmd(date) || !Number.isSafeInteger(q) || q <= 0) return;
    const a = parseDigits(amountIn.value);
    const p = parseDigits(priceIn.value);
    // 받은 돈: 금액이 있으면 금액, 없으면 단가×수량.
    let proceeds = null;
    if (Number.isSafeInteger(a)) proceeds = BigInt(a);
    else if (Number.isSafeInteger(p)) proceeds = BigInt(p) * BigInt(q);
    if (proceeds === null) return;
    let data;
    try {
      data = await getHoldings({ as_of: date });
    } catch {
      return;
    }
    if (token !== estToken) return;
    const key = foldName(name);
    const item = (Array.isArray(data.items) ? data.items : []).find((i) => i && typeof i.name === 'string' && foldName(i.name) === key);
    if (!item || item.complete !== true || !isNum(item.avg_price) || !isNum(item.quantity) || item.quantity <= 0) return;
    // 고치는 중인 매도가 이미 계산에 들어 있으면 그 수량만큼은 판 것으로 친다(이동평균에서 매도는 평균 단가를 바꾸지 않는다).
    let held = item.quantity;
    if (editing && base.side === 'sell' && isNum(base.quantity) && base.instrument && foldName(base.instrument) === key && base.date <= date) {
      held += base.quantity;
    }
    if (q > held) return;
    const estimate = proceeds - BigInt(item.avg_price) * BigInt(q);
    if (estimate >= BigInt(MAX_ABS) || estimate <= -BigInt(MAX_ABS)) return;
    // 이미 그 값이 들어 있으면 단추를 보이지 않는다.
    const typed = parseDigits(pnlIn.value);
    if (Number.isSafeInteger(typed) && (pnlSign.value === 'minus' ? -typed : typed) === Number(estimate)) return;
    estValue = Number(estimate);
    estBtn.textContent = `평균 단가 ${groupDigits(item.avg_price)}원 기준 예상 손익 ${formatPnl(estValue).text} 채우기`;
    estBtn.hidden = false;
    estHint.hidden = false;
  }

  estBtn.addEventListener('click', () => {
    if (estValue === null) return;
    pnlSign.value = estValue < 0 ? 'minus' : 'plus';
    pnlIn.value = groupDigits(Math.abs(estValue));
    clearRateInput();
    updateRatePreview();
    clearError('pnl');
    formMsg.textContent = '';
    hideEstimate();
  });
  buyBtn.addEventListener('click', () => setSide('buy'));
  sellBtn.addEventListener('click', () => setSide('sell'));
  pnlIn.addEventListener('blur', syncSide);

  function updateFill() {
    const q = parseDigits(qtyIn.value);
    const p = parseDigits(priceIn.value);
    fillValue = null;
    if (Number.isSafeInteger(q) && Number.isSafeInteger(p) && q > 0 && p > 0) {
      const product = q * p;
      if (Number.isSafeInteger(product) && product < MAX_ABS && parseDigits(amountIn.value) !== product) fillValue = product;
    }
    fillBtn.hidden = fillValue === null;
    if (fillValue !== null) fillBtn.textContent = `수량×단가 = ${groupDigits(fillValue)}원 채우기`;
  }
  fillBtn.addEventListener('click', () => {
    if (fillValue === null) return;
    amountIn.value = groupDigits(fillValue);
    clearError('amount');
    amountIn.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // ----- 오류 -----

  function setError(key, message) {
    const f = fields[key];
    if (!f) return false;
    f.msg.textContent = message;
    f.msg.classList.add('is-error');
    f.control.setAttribute('aria-invalid', 'true');
    // 오류 문장이 같은 내용을 말하므로 매수 안내는 잠시 숨긴다.
    if (key === 'pnl') pnlHint.hidden = true;
    return true;
  }

  function clearError(key) {
    const f = fields[key];
    if (!f) return;
    f.msg.textContent = '';
    f.control.removeAttribute('aria-invalid');
    if (key === 'pnl') pnlHint.hidden = false;
  }

  function clearErrors() {
    for (const key of Object.keys(fields)) clearError(key);
    formMsg.textContent = '';
  }

  function focusField(key) {
    const f = fields[key];
    if (!f) return;
    if (key === 'pnl') pnlField.hidden = false;
    f.control.focus();
    f.control.scrollIntoView({ block: 'center' });
  }

  const watch = [
    ['date', dateIn, 'change'],
    ['instrument', instIn, 'input'],
    ['quantity', qtyIn, 'input'],
    ['price', priceIn, 'input'],
    ['amount', amountIn, 'input'],
    ['pnl', pnlIn, 'input'],
    ['pnl', pnlSign, 'change'],
    ['note', noteIn, 'input'],
    ['tags', tagInput, 'input'],
  ];
  for (const [key, control, type] of watch) {
    control.addEventListener(type, () => {
      clearError(key);
      formMsg.textContent = '';
      if (key === 'quantity' || key === 'price' || key === 'amount') updateFill();
      if (key === 'pnl') clearRateInput();
      if (key === 'amount') applyRateInput();
      else if (key === 'pnl') updateRatePreview();
      if (key === 'quantity' || key === 'price' || key === 'amount' || key === 'date' || key === 'pnl') scheduleEstimate();
    });
  }
  instIn.addEventListener('change', scheduleEstimate);

  // ----- 값 -----

  function digitsKey(input) {
    return input.value.replace(/[,\s]/g, '');
  }

  function snapshot() {
    return JSON.stringify([
      dateIn.value,
      side,
      instIn.value.trim(),
      digitsKey(qtyIn),
      digitsKey(priceIn),
      digitsKey(amountIn),
      pnlIn.value.trim() ? `${pnlSign.value}${digitsKey(pnlIn)}` : '',
      rateIn.value.trim(),
      noteIn.value,
      tags.values(),
      tagInput.value.trim(),
    ]);
  }

  /** 화면의 값을 읽는다. 숫자로 읽을 수 없는 칸만 여기서 막고, 나머지 규칙(범위·매수의 실현손익)은 서버가 판단한다. */
  function collect() {
    const errors = [];
    const rateError = rateInputError();
    if (rateError) errors.push(['rate', rateError]);
    if (!isValidYmd(dateIn.value)) errors.push(['date', '날짜를 고르세요.']);
    if (side !== 'buy' && side !== 'sell') errors.push(['side', '매수 또는 매도를 골라 주세요.']);
    if (tags.values().length > 10 || tags.values().some((name) => !name.trim() || [...name].length > 20 || TAG_FORBIDDEN.test(name))) {
      errors.push(['tags', '거래 태그는 10개까지, 이름은 1~20자로 넣고 쉼표·세미콜론·줄바꿈을 빼 주세요.']);
    }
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
    const price = read('price', priceIn);
    const amount = read('amount', amountIn);
    const pnlAbs = read('pnl', pnlIn);
    if (errors.length) return { errors };
    return {
      value: {
        date: dateIn.value,
        side,
        instrument: normalizeName(instIn.value) || null,
        quantity,
        price,
        amount,
        realized_pnl: pnlAbs === null ? null : pnlSign.value === 'minus' ? -pnlAbs : pnlAbs,
        note: noteIn.value,
        tags: tags.values(),
      },
    };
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
      // 로그인 화면이 뜨는 동안 이 창은 내려 두었다가, 다시 로그인하면 그대로 다시 뜬다.
      formMsg.textContent = '로그인이 끊겨 저장하지 못했습니다. 입력한 내용은 그대로 있으니 저장을 다시 누르세요.';
      return;
    }
    const key = err.status === 422 ? fieldForError(err) : null;
    if (key && setError(key, err.message)) {
      focusField(key);
    } else {
      formMsg.textContent = err.message;
    }
  }

  // ----- 열고 닫기 -----

  let initial = null;
  const isDirty = () => initial !== null && snapshot() !== initial;
  const close = openModal(dialog, {
    // 브라우저가 Esc·뒤로 가기를 막지 못하게 한 경우: 내용이 있으면 다시 열고 먼저 묻는다.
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
      message: '저장하지 않은 거래 내용은 사라집니다.',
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
  // Esc와 안드로이드 뒤로 가기는 dialog의 cancel로 온다. 내용이 있으면 먼저 묻는다.
  // 막을 수 없는 cancel(사용자 동작 없이 온 경우)은 닫힌 뒤 keepOpen이 다시 열고 묻는다.
  dialog.addEventListener('cancel', (event) => {
    if (!event.cancelable) return;
    event.preventDefault();
    requestClose();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 중복 누름으로 거래가 두 번 생기지 않게
    clearErrors();
    // 태그 칸에 쓰고 '추가'를 누르지 않은 값은 넣고 저장한다(넣을 수 없으면 멈춘다).
    if (tags.pending() && !tags.commitPending()) {
      tagInput.focus();
      return;
    }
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
        if (key === 'tags') {
          if (JSON.stringify(value) !== JSON.stringify(baseTags)) patch.tags = value;
          continue;
        }
        const before = key === 'note' ? base.note || '' : base[key] ?? null;
        if (value !== before) patch[key] = value;
      }
      if (!Object.keys(patch).length) {
        formMsg.textContent = '바뀐 내용이 없습니다.';
        return;
      }
      body = patch;
    } else if (assetId) {
      body = { ...body, asset_id: assetId };
    }
    saving = true;
    setBusy(true, '저장하는 중…');
    try {
      const saved = editing ? await api.patchTrade(base.id, body) : await api.createTrade(body);
      bumpData();
      close();
      toast(editing ? '거래를 고쳤습니다.' : '거래를 저장했습니다.', { tone: 'success' });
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
      const ok = await confirmDialog({
        title: '이 거래를 삭제할까요?',
        message: '삭제하면 되돌릴 수 없습니다. 근거 캡처 사진은 지워지지 않습니다.',
        confirmLabel: '삭제',
        danger: true,
      });
      if (!ok || saving) return;
      saving = true;
      setBusy(true, '삭제하는 중…');
      try {
        await api.deleteTrade(base.id);
        bumpData();
        close();
        toast('거래를 삭제했습니다.');
        if (onDeleted) onDeleted(base);
      } catch (err) {
        vibrate([15, 60, 15]);
        saving = false;
        setBusy(false);
        formMsg.textContent = err.message;
      }
    });
  }

  // 자판의 Enter: 다음 칸으로(enterkeyhint=next), 마지막 숫자 칸에서는 저장(enterkeyhint=done).
  function enterOrder() {
    const order = [instIn, qtyIn, priceIn, amountIn];
    if (!pnlField.hidden) order.push(pnlIn);
    return order;
  }
  function syncEnterHints() {
    const order = enterOrder();
    for (const el of order) el.setAttribute('enterkeyhint', el === order[order.length - 1] ? 'done' : 'next');
  }
  for (const el of [instIn, qtyIn, priceIn, amountIn, pnlIn]) {
    el.addEventListener('focus', syncEnterHints);
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      const order = enterOrder();
      const at = order.indexOf(el);
      if (at >= 0 && at < order.length - 1) order[at + 1].focus();
      else form.requestSubmit ? form.requestSubmit(saveBtn) : saveBtn.click();
    });
  }

  syncSide();
  updateFill();
  syncEnterHints();
  // 열 때 초점: 마우스·키보드 기기는 첫 칸(종목), 휴대폰은 제목(자판이 갑자기 시트를 덮지 않게).
  focusSheetStart(title, editing ? null : instIn);
  return close;
}
