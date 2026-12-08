// 시장 일지(계약 F39, 앱 제보 34): 날짜마다 코스피·코스닥 지수, 투자자별 순매수(억원), 오늘·누적 수익(평가 기준, 직접 입력),
// 메모, 지수 캡처. 실현손익·배당금 합계와 섞지 않는 참고 기록이다.
// - 캡처는 기존 사진 올리기로 올린다(kind=memo라 거래를 만들지 않는다). 인식이 켜져 있으면 읽은 값을 빈 칸에만 채운다.
// - 지수·수익의 색은 한국식이다: 오름·이익 빨강, 내림·손실 파랑.

import { h, uid } from './dom.js';
import { api, uploadFile } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, openModal, toast } from './components.js';
import { assetHash, groupDigits, isNum, NONE, signClass, thumbUrl } from './format.js';
import { formatDateLong, formatDateWeekday, isValidYmd, todayYmd } from './dates.js';

export const PROFIT_LABEL = '평가 기준 수익, 직접 입력';
const PROFIT_HINT = '증권 앱이 보여 주는 수익을 옮겨 적는 참고 기록입니다. 실현손익 합계에 더하지 않습니다. 1.5억·300만처럼 적어도 됩니다.';
const MARKETS = [
  ['kospi', '코스피'],
  ['kosdaq', '코스닥'],
];
const INVESTORS = [
  ['individual', '개인'],
  ['foreign', '외국인'],
  ['institution', '기관'],
];
const INDEX_FIELDS = ['close', 'change', 'change_pct', 'individual', 'foreign', 'institution'];
const MAX_ASSETS = 10;
const UPLOAD_META = { kind: 'memo', tags: ['시장 일지'], title: '시장 일지 캡처' };
const ANALYSIS_WAIT_MS = 40000;

// ---------- 숫자 ----------

/** 소수 자릿수를 고정한 쉼표 숫자(부호 없이). */
function decimalText(n, digits) {
  const [whole, frac] = Math.abs(n).toFixed(digits).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
}

function signed(n, text) {
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${text}`;
}

// 칸 종류별로 받는 단위와 곱할 10의 거듭제곱. index: 지수·대비·등락률, investor: 순매수(억원 칸), won: 수익(원 칸).
const UNITS = {
  index: [[/(%|p|pt)$/i, 0]],
  investor: [[/(억원|억)$/, 0]],
  won: [
    [/억원?$/, 8],
    [/만원?$/, 4],
    [/원$/, 0],
  ],
};

/** 소수점을 오른쪽으로 places칸 옮긴 숫자 글자(부동소수점 오차 없이). */
function shiftDecimal(digits, places) {
  if (!places) return digits;
  const [whole, frac = ''] = digits.split('.');
  const padded = frac.padEnd(places, '0');
  const rest = padded.slice(places);
  return `${whole}${padded.slice(0, places)}${rest ? `.${rest}` : ''}`;
}

/**
 * 입력 칸 글자 → 숫자. 빈 칸 null, 읽을 수 없으면 NaN. ▲·▼·+·-·쉼표를 받는다.
 * 단위는 칸마다 다르다: index는 %·p, investor는 억·억원(칸 자체가 억원), won은 원·만·억(만은 ×10^4, 억은 ×10^8).
 */
export function parseSigned(text, kind = 'index') {
  const trimmed = String(text).replace(/[\s,]/g, '');
  if (!trimmed) return null;
  let raw = trimmed;
  let places = 0;
  for (const [unit, shift] of UNITS[kind] || []) {
    if (unit.test(raw)) {
      raw = raw.replace(unit, '');
      places = shift;
      break;
    }
  }
  raw = raw.replace(/^▲/, '+').replace(/^▼/, '-').replace(/^[−–]/, '-');
  const m = /^([+-]?)(\d+(?:\.\d+)?)$/.exec(raw);
  if (!m) return Number.NaN;
  return Number(`${m[1]}${shiftDecimal(m[2], places)}`);
}

function inputText(value, field) {
  if (!isNum(value)) return '';
  const digits = ['close', 'change', 'change_pct'].includes(field) ? 2 : 0;
  return `${value < 0 ? '-' : ''}${decimalText(value, digits)}`;
}

// ---------- 보기 ----------

function indexLine(name, index) {
  const ix = index && typeof index === 'object' ? index : {};
  const direction = isNum(ix.change) && ix.change !== 0 ? ix.change : isNum(ix.change_pct) ? ix.change_pct : 0;
  const cls = signClass(direction);
  const parts = [];
  if (isNum(ix.change)) parts.push(`${ix.change > 0 ? '▲' : ix.change < 0 ? '▼' : ''}${decimalText(ix.change, 2)}`);
  if (isNum(ix.change_pct)) parts.push(signed(ix.change_pct, `${decimalText(ix.change_pct, 2)}%`));
  const investors = INVESTORS.filter(([key]) => isNum(ix[key]));
  if (!isNum(ix.close) && !parts.length && !investors.length) return null;
  return h(
    'div',
    { class: 'mj-index' },
    h(
      'p',
      { class: 'mj-index-head' },
      h('span', { class: 'mj-index-name' }, name),
      h('span', { class: 'mj-index-close num' }, isNum(ix.close) ? decimalText(ix.close, 2) : NONE),
      parts.length ? h('span', { class: `mj-index-change num ${cls}` }, parts.join(' ')) : null,
    ),
    investors.length
      ? h(
          'p',
          { class: 'mj-investors' },
          investors.map(([key, label]) =>
            h('span', { class: 'mj-investor' }, `${label} `, h('span', { class: `num ${signClass(ix[key])}` }, signed(ix[key], groupDigits(ix[key])))),
          ),
          h('span', { class: 'mj-unit' }, '억원'),
        )
      : null,
  );
}

function profitLine(label, value) {
  if (!isNum(value)) return null;
  return h(
    'p',
    { class: 'mj-profit' },
    h('span', { class: 'mj-profit-label' }, label),
    h('span', { class: `mj-profit-value num ${signClass(value)}` }, signed(value, `${groupDigits(value)}원`)),
  );
}

function thumbs(assets, { links = true } = {}) {
  const list = Array.isArray(assets) ? assets.filter((a) => a && typeof a.id === 'string') : [];
  if (!list.length) return null;
  return h(
    'div',
    { class: 'mj-thumbs' },
    list.map((asset, i) => {
      const img = h('img', { class: 'mj-thumb-img', src: thumbUrl(asset), alt: `시장 일지 캡처 ${i + 1}`, loading: 'lazy', decoding: 'async' });
      img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
      return links ? h('a', { class: 'mj-thumb', href: assetHash(asset.id) }, img) : h('span', { class: 'mj-thumb' }, img);
    }),
  );
}

/** 일지 한 건의 내용(지수 두 줄·수익·메모·썸네일). 머리(날짜)는 부르는 쪽이 붙인다. */
export function journalBody(entry) {
  const profits = [profitLine('오늘의 투자수익', entry.today_profit), profitLine('누적 수익', entry.total_profit)].filter(Boolean);
  return h(
    'div',
    { class: 'mj-body' },
    MARKETS.map(([key, name]) => indexLine(name, entry[key])),
    profits.length ? h('div', { class: 'mj-profits' }, profits, h('p', { class: 'mj-profit-note' }, PROFIT_LABEL)) : null,
    typeof entry.memo === 'string' && entry.memo ? h('p', { class: 'mj-memo' }, entry.memo) : null,
    thumbs(entry.assets),
  );
}

/** 목록·달력의 카드. onEdit가 있으면 `고치기` 단추. */
export function journalCard(entry, { onEdit, showDate = true, tag = 'li' } = {}) {
  return h(
    tag,
    { class: 'mj-card', 'data-date': entry.date },
    h(
      'div',
      { class: 'mj-card-head' },
      showDate ? h('h3', { class: 'mj-date' }, isValidYmd(entry.date) ? formatDateWeekday(entry.date) : entry.date) : h('span'),
      onEdit ? h('button', { type: 'button', class: 'btn btn-small', 'aria-label': `${formatDateLong(entry.date)} 시장 일지 고치기`, onclick: () => onEdit(entry) }, '고치기') : null,
    ),
    journalBody(entry),
  );
}

// ---------- 입력·수정 시트 ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 사진 인식이 끝나길 기다린다(최대 40초). 끝난 사진(또는 마지막으로 본 사진)을 돌려준다. */
async function waitAnalysis(id, isOpen) {
  const start = Date.now();
  let asset = null;
  while (Date.now() - start < ANALYSIS_WAIT_MS && isOpen()) {
    try {
      asset = await api.getAsset(id);
    } catch {
      return asset;
    }
    const state = asset && asset.analysis ? asset.analysis.state : null;
    if (state !== 'pending' && state !== 'running') return asset;
    await sleep(1500);
  }
  return asset;
}

/**
 * 시장 일지 입력·고치기 시트. date가 있으면 그 날짜(없으면 오늘)로 열고, 그 날짜에 일지가 있으면 불러와 고친다.
 * entry를 주면 그 일지로 바로 연다. onSaved(entry), onDeleted(date).
 */
export function openJournalDialog({ date = null, entry = null, onSaved, onDeleted } = {}) {
  const titleId = uid('dlg');
  let saving = false;
  let asking = false;
  let loaded = entry && isValidYmd(entry.date) ? entry : null;
  let assets = [];
  let uploading = 0;
  let loadToken = 0;
  let open = true;
  const fields = {};

  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' });
  const dateIn = h('input', {
    type: 'date',
    class: 'input',
    required: true,
    min: '1900-01-01',
    max: '9999-12-31',
    value: loaded ? loaded.date : isValidYmd(date) ? date : todayYmd(),
  });
  const dateNote = h('p', { class: 'field-hint', role: 'status' });

  function fieldBox(key, label, control, { hint = null, cls = '' } = {}) {
    if (!control.id) control.id = uid('mj');
    const msg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
    const hintEl = hint ? h('p', { class: 'field-hint', id: uid('hint') }, hint) : null;
    control.setAttribute('aria-describedby', [msg.id, hintEl ? hintEl.id : null].filter(Boolean).join(' '));
    fields[key] = { control, msg };
    control.addEventListener('input', () => {
      msg.textContent = '';
      control.removeAttribute('aria-invalid');
      formMsg.textContent = '';
    });
    return h('div', { class: `field ${cls}`.trim(), 'data-field': key }, h('label', { class: 'field-label', for: control.id }, label), control, hintEl, msg);
  }

  const numIn = (placeholder) =>
    h('input', { type: 'text', class: 'input num-input', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'next', placeholder });

  // 칸: inputs['kospi.close'] …
  const inputs = {};
  const marketSets = MARKETS.map(([key, name]) => {
    for (const field of INDEX_FIELDS) inputs[`${key}.${field}`] = numIn(field === 'close' ? '0.00' : field === 'change_pct' ? '+0.00' : '-0');
    const box = (field, label) => fieldBox(`${key}.${field}`, label, inputs[`${key}.${field}`]);
    return h(
      'fieldset',
      { class: 'mj-set' },
      h('legend', { class: 'mj-legend' }, name),
      h('div', { class: 'mj-grid' }, box('close', '종가'), box('change', '전일 대비'), box('change_pct', '등락률(%)')),
      h('div', { class: 'mj-grid' }, INVESTORS.map(([field, label]) => box(field, `${label}(억원)`))),
    );
  });
  inputs.today_profit = numIn('-0');
  inputs.total_profit = numIn('0');
  const profitSet = h(
    'fieldset',
    { class: 'mj-set mj-profit-set' },
    h('legend', { class: 'mj-legend' }, PROFIT_LABEL),
    h('p', { class: 'field-hint' }, PROFIT_HINT),
    h('div', { class: 'field-pair' }, fieldBox('today_profit', '오늘의 투자수익(원)', inputs.today_profit), fieldBox('total_profit', '누적 수익(원)', inputs.total_profit)),
  );
  const memoIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000 });

  // 캡처
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const uploadBtn = h('button', { type: 'button', class: 'btn btn-block' }, '지수 캡처 올리기');
  const thumbList = h('ul', { class: 'mj-edit-thumbs' });
  const captureNote = h('p', { class: 'field-hint', role: 'status' });
  const captureSet = h(
    'fieldset',
    { class: 'mj-set' },
    h('legend', { class: 'mj-legend' }, '캡처'),
    h('p', { class: 'field-hint' }, `지수 화면 캡처를 ${MAX_ASSETS}장까지 붙입니다. 캡처 보관함에도 함께 들어갑니다.`),
    thumbList,
    uploadBtn,
    fileIn,
    captureNote,
  );

  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger btn-block', hidden: true }, '이 날짜의 시장 일지 지우기');
  const fieldset = h(
    'fieldset',
    { class: 'fieldset' },
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: (dateIn.id = uid('mj')) }, '날짜'), dateIn, dateNote),
    captureSet,
    marketSets,
    profitSet,
    fieldBox('memo', '메모', memoIn),
  );
  const form = h(
    'form',
    { class: 'form sheet-form', novalidate: true },
    fieldset,
    formMsg,
    deleteBtn,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, saveBtn),
  );
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet trade-sheet journal-sheet', 'aria-labelledby': titleId },
    h('div', { class: 'sheet-head' }, title, h('p', { class: 'hint' }, '지수와 수익은 아는 것만 적어도 됩니다. 내림·순매도·손실은 앞에 -를 붙입니다.')),
    form,
  );

  // ----- 값 채우기 -----

  function renderThumbs() {
    thumbList.replaceChildren(
      ...assets.map((asset, i) =>
        h(
          'li',
          { class: 'mj-edit-thumb' },
          h('img', { class: 'mj-thumb-img', src: thumbUrl(asset), alt: `붙인 캡처 ${i + 1}` }),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-icon mj-thumb-remove',
              'aria-label': `캡처 ${i + 1} 빼기`,
              onclick: () => {
                assets = assets.filter((a) => a.id !== asset.id);
                renderThumbs();
              },
            },
            '×',
          ),
        ),
      ),
    );
    thumbList.hidden = !assets.length;
    uploadBtn.disabled = saving || assets.length + uploading >= MAX_ASSETS;
  }

  function fill(data) {
    for (const [key] of MARKETS) {
      const ix = data && data[key] && typeof data[key] === 'object' ? data[key] : {};
      for (const field of INDEX_FIELDS) inputs[`${key}.${field}`].value = inputText(ix[field], field);
    }
    inputs.today_profit.value = inputText(data ? data.today_profit : null, 'today_profit');
    inputs.total_profit.value = inputText(data ? data.total_profit : null, 'total_profit');
    memoIn.value = data && typeof data.memo === 'string' ? data.memo : '';
    assets = data && Array.isArray(data.assets) ? data.assets.filter((a) => a && typeof a.id === 'string') : [];
    renderThumbs();
  }

  function showMode() {
    title.textContent = loaded ? '시장 일지 고치기' : '시장 일지 기록';
    deleteBtn.hidden = !loaded;
  }

  /** 빈 칸에만 읽은 값을 넣는다. 넣은 칸 수. */
  function fillEmpty(read) {
    let count = 0;
    const put = (input, value, field) => {
      if (!isNum(value) || input.value.trim()) return;
      input.value = inputText(value, field);
      count += 1;
    };
    for (const [key] of MARKETS) {
      const ix = read && read[key] && typeof read[key] === 'object' ? read[key] : {};
      for (const field of INDEX_FIELDS) put(inputs[`${key}.${field}`], ix[field], field);
    }
    put(inputs.today_profit, read ? read.today_profit : null, 'today_profit');
    put(inputs.total_profit, read ? read.total_profit : null, 'total_profit');
    return count;
  }

  // ----- 날짜를 바꾸면 그 날짜의 일지를 읽는다 -----

  async function loadDate(day, { force = false } = {}) {
    loadToken += 1;
    const mine = loadToken;
    dateNote.textContent = '';
    if (!isValidYmd(day)) return;
    let found = null;
    try {
      const res = await api.listJournal({ from: day, to: day, limit: 1 });
      found = Array.isArray(res.items) ? res.items.find((item) => item && item.date === day) || null : null;
    } catch {
      if (mine === loadToken) dateNote.textContent = '이 날짜의 일지를 읽지 못했습니다. 저장하면 이 내용으로 씁니다.';
      return;
    }
    if (mine !== loadToken || !open) return;
    const clean = force || snapshot() === initial;
    if (found && clean) {
      loaded = found;
      fill(found);
      initial = snapshot();
    } else if (found) {
      loaded = found;
      dateNote.textContent = '이 날짜에는 이미 일지가 있습니다. 저장하면 지금 입력한 내용으로 바꿉니다.';
    } else {
      loaded = null;
      if (clean) {
        fill(null);
        initial = snapshot();
      }
    }
    showMode();
  }

  dateIn.addEventListener('change', () => loadDate(dateIn.value));

  // ----- 캡처 올리기 -----

  uploadBtn.addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', async () => {
    const files = Array.from(fileIn.files || []).slice(0, Math.max(0, MAX_ASSETS - assets.length - uploading));
    fileIn.value = '';
    if (!files.length) return;
    const day = isValidYmd(dateIn.value) ? dateIn.value : todayYmd();
    uploading += files.length;
    renderThumbs();
    captureNote.textContent = `캡처 ${files.length}장을 올리는 중…`;
    const added = [];
    for (const file of files) {
      try {
        const res = await uploadFile(file, { ...UPLOAD_META, dates: [day] });
        const asset = (Array.isArray(res.items) && res.items[0]) || (Array.isArray(res.duplicates) && res.duplicates[0]) || null;
        if (asset && typeof asset.id === 'string' && !assets.some((a) => a.id === asset.id)) {
          assets.push(asset);
          added.push(asset);
        }
      } catch (err) {
        captureNote.textContent = `캡처를 올리지 못했습니다. ${err.message}`;
      } finally {
        uploading -= 1;
        if (open) renderThumbs();
      }
    }
    if (!open || !added.length) return;
    bumpData();
    captureNote.textContent = '캡처에서 지수와 수익을 읽는 중…';
    let filled = 0;
    let anyRead = false;
    for (const asset of added) {
      const done = await waitAnalysis(asset.id, () => open);
      if (!open) return;
      if (!done || !done.analysis || done.analysis.state !== 'done') continue;
      try {
        const read = await api.journalSuggest(asset.id);
        anyRead = true;
        filled += fillEmpty(read);
      } catch {
        // 읽기는 가능한 만큼만 한다. 실패하면 직접 입력한다.
      }
    }
    if (!open) return;
    captureNote.textContent = filled
      ? `캡처에서 읽은 값 ${filled}칸을 채웠어요. 맞는지 확인해 주세요.`
      : anyRead
        ? '캡처에서 새로 채울 값을 찾지 못했어요. 직접 입력해 주세요.'
        : '자동으로 읽지 못했어요. 직접 입력해 주세요.';
  });

  // ----- 모으기 -----

  const snapshot = () =>
    JSON.stringify([dateIn.value, ...Object.values(inputs).map((input) => input.value.replace(/[\s,]/g, '')), memoIn.value, assets.map((a) => a.id)]);

  function setError(key, message) {
    const f = fields[key];
    if (!f) return false;
    f.msg.textContent = message;
    f.control.setAttribute('aria-invalid', 'true');
    return true;
  }

  function clearErrors() {
    for (const f of Object.values(fields)) {
      f.msg.textContent = '';
      f.control.removeAttribute('aria-invalid');
    }
    formMsg.textContent = '';
  }

  function focusField(key) {
    const f = fields[key];
    if (!f) return;
    f.control.focus();
    f.control.scrollIntoView({ block: 'center' });
  }

  function collect() {
    const errors = [];
    if (!isValidYmd(dateIn.value)) errors.push(['date', '날짜를 고르세요.']);
    const read = (key, { kind = 'index', integer = false, positive = false } = {}) => {
      const n = parseSigned(inputs[key].value, kind);
      if (n === null) return null;
      if (Number.isNaN(n)) {
        errors.push([key, '숫자만 넣으세요. 앞에 - 를 붙일 수 있습니다.']);
        return null;
      }
      if (integer && !Number.isInteger(n)) {
        errors.push([key, '소수점 없이 넣으세요.']);
        return null;
      }
      if (positive && n <= 0) {
        errors.push([key, '0보다 큰 값을 넣으세요.']);
        return null;
      }
      return n;
    };
    const body = {};
    for (const [key] of MARKETS) {
      body[key] = {
        close: read(`${key}.close`, { positive: true }),
        change: read(`${key}.change`),
        change_pct: read(`${key}.change_pct`),
      };
      for (const [field] of INVESTORS) body[key][field] = read(`${key}.${field}`, { kind: 'investor', integer: true });
    }
    body.today_profit = read('today_profit', { kind: 'won', integer: true });
    body.total_profit = read('total_profit', { kind: 'won', integer: true });
    body.memo = memoIn.value.trim() || null;
    body.asset_ids = assets.map((a) => a.id);
    if (errors.length) return { errors };
    const empty =
      MARKETS.every(([key]) => INDEX_FIELDS.every((field) => body[key][field] === null)) &&
      body.today_profit === null &&
      body.total_profit === null &&
      !body.memo &&
      !body.asset_ids.length;
    if (empty) return { errors: [['form', '기록할 내용을 하나 이상 입력해 주세요.']] };
    return { body };
  }

  function setBusy(busy, label) {
    fieldset.disabled = busy;
    saveBtn.disabled = busy;
    cancelBtn.disabled = busy;
    deleteBtn.disabled = busy;
    saveBtn.textContent = busy && label ? label : '저장';
  }

  // ----- 열고 닫기 -----

  let initial = null;
  const isDirty = () => initial !== null && snapshot() !== initial;
  const closeModal = openModal(dialog, {
    keepOpen: () => {
      if (saving) return true;
      if (!isDirty()) return false;
      setTimeout(requestClose, 0);
      return true;
    },
    onClose: () => {
      open = false;
    },
  });
  const close = () => {
    open = false;
    closeModal();
  };
  fill(loaded);
  showMode();
  initial = snapshot();
  if (!loaded) loadDate(dateIn.value, { force: false });

  async function requestClose() {
    if (saving) return;
    if (isDirty()) {
      if (asking) return;
      asking = true;
      const ok = await confirmDialog({
        title: '입력한 내용을 버릴까요?',
        message: '저장하지 않은 시장 일지 내용은 사라집니다. 이미 올린 캡처는 캡처 보관함에 남습니다.',
        confirmLabel: '버리기',
        cancelLabel: '계속 입력',
        danger: true,
      });
      asking = false;
      if (!ok) return;
    }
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
    if (uploading > 0) {
      formMsg.textContent = '캡처를 올리는 중입니다. 끝난 뒤 저장하세요.';
      return;
    }
    const result = collect();
    if (result.errors) {
      for (const [key, message] of result.errors) if (!setError(key, message)) formMsg.textContent = message;
      focusField(result.errors[0][0]);
      return;
    }
    const day = dateIn.value;
    saving = true;
    setBusy(true, '저장하는 중…');
    try {
      const saved = await api.putJournal(day, result.body);
      bumpData();
      close();
      toast(loaded ? '시장 일지를 고쳤습니다' : '시장 일지를 기록했습니다');
      if (onSaved) onSaved(saved);
    } catch (err) {
      saving = false;
      setBusy(false);
      if (err.status === 401) {
        formMsg.textContent = '로그인이 끊겨 저장하지 못했습니다. 입력한 내용은 그대로 있으니 저장을 다시 누르세요.';
      } else if (err.status === 404 || err.status === 405) {
        formMsg.textContent = '이 서버는 아직 시장 일지를 지원하지 않습니다. 서버를 0.22.0 이상으로 올리면 쓸 수 있습니다.';
      } else if (err.status === 422 && err.field && setError(err.field, err.message)) {
        focusField(err.field);
      } else {
        formMsg.textContent = err.message;
      }
    }
  });

  deleteBtn.addEventListener('click', async () => {
    if (saving || !loaded) return;
    const day = loaded.date;
    const ok = await confirmDialog({
      title: `${formatDateLong(day)} 시장 일지를 지울까요?`,
      message: '지우면 되돌릴 수 없습니다. 붙인 캡처는 캡처 보관함에 남습니다.',
      confirmLabel: '지우기',
      danger: true,
    });
    if (!ok || saving) return;
    saving = true;
    setBusy(true, '지우는 중…');
    try {
      await api.deleteJournal(day);
      bumpData();
      close();
      toast('시장 일지를 지웠습니다');
      if (onDeleted) onDeleted(day);
    } catch (err) {
      saving = false;
      setBusy(false);
      formMsg.textContent = err.message;
    }
  });

  focusSheetStart(title, null);
  return close;
}
