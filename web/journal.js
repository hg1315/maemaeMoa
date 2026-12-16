// 시장 일지(계약 F39, 앱 제보 34): 날짜마다 코스피·코스닥 지수, 투자자별 순매수(억원), 오늘·누적 수익(평가 기준, 직접 입력),
// 메모, 지수 캡처. 실현손익·배당금 합계와 섞지 않는 참고 기록이다.
// - 0.22.3(앱 제보 39)부터 시트는 지수·등락률·오늘의 손익·누적 수익·메모만 받는다. 옛 일지의 다른 값은 보이고, 고쳐도 남는다.
// - 0.23.0(앱 제보 42): 시트에서 캡처를 올리면 보이는 칸(과 날짜)만 읽어 채운다.
// - 지수·수익의 색은 한국식이다: 오름·이익 빨강, 내림·손실 파랑.

import { h, uid } from './dom.js';
import { api, uploadFile } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, makeLinkPressable, openModal, pressAction, toast, vibrate } from './components.js';
import { assetHash, formatPnl, groupDigits, isNum, NONE, signClass, thumbUrl } from './format.js';
import { formatDateLong, formatDateWeekday, isValidYmd, parseYmd, todayYmd, weekday } from './dates.js';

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
// 고른 방향이 부호가 되는 칸(앱 제보 36).
const DIRECTED_FIELDS = ['change', 'change_pct'];
// 0.22.4(앱 제보 40): 오늘의 손익만 수익/손실 고르기, 누적 수익은 부호를 그대로 적는 금액 칸.
const SIGN_KEYS = [...MARKETS.map(([key]) => key), 'today_profit'];
// 0.22.3(앱 제보 39): 시트에는 지수와 등락률만 보인다. 나머지(전일 대비·순매수·캡처)는 숨기고 고칠 때 그대로 실어 보낸다.
const FORM_INDEX_FIELDS = ['close', 'change_pct'];
const HIDDEN_INDEX_FIELDS = INDEX_FIELDS.filter((field) => !FORM_INDEX_FIELDS.includes(field));
// 0.23.0(앱 제보 42): 시트에서 캡처를 올려 보이는 칸만 채운다. 캡처는 기존 사진 올리기로 올린다(계약 F39 인식 절).
export const MAX_ASSETS = 10;
const UPLOAD_META = { kind: 'memo', tags: ['시장 일지'], title: '시장 일지 캡처' };
const ANALYSIS_WAIT_MS = 40000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function inputText(value, field, { unsigned = false } = {}) {
  if (!isNum(value)) return '';
  const digits = ['close', 'change', 'change_pct'].includes(field) ? 2 : 0;
  return `${value < 0 && !unsigned ? '-' : ''}${decimalText(value, digits)}`;
}

/**
 * 칸 앞의 부호를 떼어 낸다(앱 제보 36·37). ▼·-·−는 -1, ▲·+는 1, 없으면 0.
 * 오르내림·수익/손실은 단추로 고르므로 칸에는 부호 없는 수만 남긴다.
 */
export function splitSign(text) {
  const s = String(text);
  const m = /^(\s*)([+\-▲▼−–△▽＋－])/.exec(s);
  if (!m) return { sign: 0, text: s };
  return { sign: '+▲△＋'.includes(m[2]) ? 1 : -1, text: s.slice(m[0].length) };
}

/** 부호 없는 수에 고른 방향을 붙인다. down이면 음수. null·NaN은 그대로, 0은 -0이 아니라 0. */
export function withDirection(n, down) {
  if (n === null || Number.isNaN(n)) return n;
  const a = Math.abs(n);
  return a === 0 ? 0 : down ? -a : a;
}

/** 부호를 그대로 적는 금액 칸(누적 수익, 앱 제보 40) → 원. 빈 칸 null, 못 읽으면 NaN, -0은 0. */
export function parseSignedWon(text) {
  const n = parseSigned(text, 'won');
  return n === 0 ? 0 : n;
}

/** 저장된 지수의 방향: change(0이거나 없으면 change_pct)가 음수면 하락. 모르면 상승. */
export function isDownIndex(index) {
  const ix = index && typeof index === 'object' ? index : {};
  if (isNum(ix.change) && ix.change !== 0) return ix.change < 0;
  return isNum(ix.change_pct) && ix.change_pct < 0;
}

/**
 * 시트에서 숨긴 값(0.22.3, 앱 제보 39)을 그 날짜의 기존 일지(previous)에서 body에 옮겨 싣는다. PUT은 통째로 쓰기 때문이다.
 * 전일 대비의 부호는 시트에서 고른 방향(downs[시장])을 따른다. previous가 없으면 숨긴 값은 비운다.
 * 캡처는 기존 일지의 것 다음에 시트에서 새로 올린 것(addedIds, 앱 제보 42)을 잇는다.
 */
export function withHiddenValues(body, previous, downs = {}, addedIds = []) {
  const prev = previous && typeof previous === 'object' ? previous : {};
  const out = { ...body };
  for (const [key] of MARKETS) {
    const old = prev[key] && typeof prev[key] === 'object' ? prev[key] : {};
    const ix = { ...(body[key] || {}) };
    for (const field of HIDDEN_INDEX_FIELDS) ix[field] = isNum(old[field]) ? old[field] : null;
    if (isNum(ix.change)) ix.change = withDirection(ix.change, Boolean(downs[key]));
    out[key] = ix;
  }
  const prevIds = Array.isArray(prev.assets) ? prev.assets.filter((a) => a && typeof a.id === 'string').map((a) => a.id) : [];
  out.asset_ids = mergeAssetIds(prevIds, addedIds);
  return out;
}

/** 기존 일지의 캡처 다음에 시트에서 새로 올린 캡처를 잇는다(순서 유지, 겹침은 하나로). */
export function mergeAssetIds(prevIds, addedIds) {
  const list = [...(Array.isArray(prevIds) ? prevIds : []), ...(Array.isArray(addedIds) ? addedIds : [])];
  return [...new Set(list.filter((id) => typeof id === 'string' && id))];
}

/**
 * 캡처에서 읽은 값(suggest 응답) → 시트에 보이는 칸의 글자와 방향(앱 제보 42).
 * 지수·등락률·오늘의 손익·누적 수익만 돌려준다. 전일 대비·순매수는 싣지 않는다.
 * values: {'kospi.close': '1,234.56', 'kospi.change_pct': '1.01', today_profit: '1,234', total_profit: '-1,234'},
 * downs: {kospi: true, today_profit: true}(음수로 읽은 것만), date: 'YYYY-MM-DD' 또는 null.
 */
export function suggestToForm(read) {
  const r = read && typeof read === 'object' ? read : {};
  const values = {};
  const downs = {};
  for (const [key] of MARKETS) {
    const ix = r[key] && typeof r[key] === 'object' ? r[key] : {};
    if (isNum(ix.close) && ix.close > 0) values[`${key}.close`] = inputText(ix.close, 'close');
    if (isNum(ix.change_pct)) {
      values[`${key}.change_pct`] = inputText(ix.change_pct, 'change_pct', { unsigned: true });
      if (ix.change_pct < 0) downs[key] = true;
    }
  }
  if (isNum(r.today_profit) && Number.isInteger(r.today_profit)) {
    values.today_profit = inputText(r.today_profit, 'today_profit', { unsigned: true });
    if (r.today_profit < 0) downs.today_profit = true;
  }
  if (isNum(r.total_profit) && Number.isInteger(r.total_profit)) values.total_profit = inputText(r.total_profit, 'total_profit');
  return { values, downs, date: isValidYmd(r.date) ? r.date : null };
}

/** 서버에서 그 날짜의 일지를 읽는다. 없으면 null, 읽지 못하면 예외. */
async function fetchJournalEntry(day) {
  const res = await api.listJournal({ from: day, to: day, limit: 1 });
  if (!res || !Array.isArray(res.items)) throw new Error('bad journal response');
  return res.items.find((item) => item && item.date === day) || null;
}

/**
 * 저장 직전에 숨긴 값을 옮길 기존 일지. known({date, entry})이 그 날짜로 확인된 것이면 그대로 쓰고,
 * 아니면 fetchEntry(day)로 다시 읽는다. 읽지 못하면 예외를 그대로 던진다(앱 제보 39 이후 데이터 보호).
 */
export async function confirmedEntry(day, known, fetchEntry) {
  if (known && known.date === day) return known.entry || null;
  const found = await fetchEntry(day);
  return found && typeof found === 'object' ? found : null;
}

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
      h('span', { class: `mj-index-close num ${parts.length ? cls : ''}`.trim() }, isNum(ix.close) ? decimalText(ix.close, 2) : NONE),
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
  const pnl = formatPnl(value);
  return h(
    'p',
    { class: 'mj-profit' },
    h('span', { class: 'mj-profit-label' }, label),
    h('span', { class: `mj-profit-value num ${pnl.cls}` }, pnl.text),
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
  const profits = [profitLine('오늘의 손익', entry.today_profit), profitLine('누적 수익', entry.total_profit)].filter(Boolean);
  return h(
    'div',
    { class: 'mj-body' },
    MARKETS.map(([key, name]) => indexLine(name, entry[key])),
    profits.length ? h('div', { class: 'mj-profits' }, profits) : null,
    typeof entry.memo === 'string' && entry.memo ? h('p', { class: 'mj-memo' }, entry.memo) : null,
    thumbs(entry.assets),
  );
}

/**
 * 홈 칸(앱 제보 38)에 쓰는 가장 최근 일지 요약: 짧은 날짜('12. 8.(월)')와 값 한 줄.
 * 값은 오늘의 손익(수익 빨강·손실 파랑), 없으면 코스피 등락률, 그것도 없으면 코스피 전일 대비(▲ 빨강·▼ 파랑), 다 없으면 null.
 */
export function journalGlance(entry) {
  const p = entry ? parseYmd(entry.date) : null;
  const date = p ? `${p.m}. ${p.d}.(${'일월화수목금토'[weekday(p.y, p.m, p.d)]})` : entry && typeof entry.date === 'string' ? entry.date : '';
  let value = null;
  if (entry && isNum(entry.today_profit)) {
    value = formatPnl(entry.today_profit);
  } else {
    const ix = entry && entry.kospi && typeof entry.kospi === 'object' ? entry.kospi : {};
    if (isNum(ix.change_pct)) value = { text: `코스피 ${signed(ix.change_pct, `${decimalText(ix.change_pct, 2)}%`)}`, cls: signClass(ix.change_pct) };
    else if (isNum(ix.change)) value = { text: `코스피 ${ix.change > 0 ? '▲' : ix.change < 0 ? '▼' : ''}${decimalText(ix.change, 2)}`, cls: signClass(ix.change) };
  }
  return { date, value };
}

/** 목록·달력의 카드. onEdit가 있으면 카드(날짜 머리 포함) 전체를 누르면 고치기 시트가 열린다(앱 제보 59). */
export function journalCard(entry, { onEdit, showDate = true, tag = 'li' } = {}) {
  const open = onEdit ? () => onEdit(entry) : null;
  const action = open ? pressAction(open, `${isValidYmd(entry.date) ? formatDateLong(entry.date) : entry.date} 시장 일지 고치기`) : null;
  const card = h(
    tag,
    { class: 'mj-card', 'data-date': entry.date },
    h(
      'div',
      { class: 'mj-card-head' },
      showDate ? h('h3', { class: 'mj-date' }, isValidYmd(entry.date) ? formatDateWeekday(entry.date) : entry.date) : h('span'),
      action,
    ),
    journalBody(entry),
  );
  if (action) makeLinkPressable(card, action);
  return card;
}

// ---------- 입력·수정 시트 ----------

/**
 * 시장 일지 입력·고치기 시트. date가 있으면 그 날짜(없으면 오늘)로 열고, 그 날짜에 일지가 있으면 불러와 고친다.
 * entry를 주면 그 일지로 바로 연다. onSaved(entry), onDeleted(date).
 */
export function openJournalDialog({ date = null, entry = null, onSaved, onDeleted } = {}) {
  const titleId = uid('dlg');
  let saving = false;
  let asking = false;
  let loaded = entry && isValidYmd(entry.date) ? entry : null;
  // 서버가 확인해 준 날짜의 일지(없으면 entry: null). 숨긴 값을 옮길 때 이것만 믿는다.
  let known = loaded ? { date: loaded.date, entry: loaded } : null;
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

  function fieldBox(key, label, control, { hint = null, cls = '', before = null } = {}) {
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
    return h(
      'div',
      { class: `field ${cls}`.trim(), 'data-field': key },
      h('label', { class: 'field-label', for: control.id }, label),
      before ? h('div', { class: 'mj-amount-row' }, before, control) : control,
      hintEl,
      msg,
    );
  }

  const numIn = (placeholder) =>
    h('input', { type: 'text', class: 'input num-input', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'next', placeholder });

  /** 두 갈래 고르기(▲ 상승/▼ 하락, 수익/손실). 누르면 onPick(down). */
  function upDown(labelText, upText, downText, onPick) {
    const upBtn = h('button', { type: 'button', class: 'seg-btn mj-pick-up', onclick: () => onPick(false) }, upText);
    const downBtn = h('button', { type: 'button', class: 'seg-btn mj-pick-down', onclick: () => onPick(true) }, downText);
    const group = h('div', { class: 'segmented segmented-fill seg-2 mj-dir', role: 'group', 'aria-label': labelText }, upBtn, downBtn);
    const show = (isDown) => {
      upBtn.setAttribute('aria-pressed', String(!isDown));
      downBtn.setAttribute('aria-pressed', String(isDown));
    };
    return { group, show };
  }

  // 오르내림(앱 제보 36)·수익/손실(앱 제보 37): true면 하락·손실. 칸에는 부호 없는 수를 적는다.
  const down = {};
  const pickers = {};
  function setDown(key, value) {
    down[key] = Boolean(value);
    const p = pickers[key];
    if (!p) return;
    p.show(down[key]);
    p.box.classList.toggle('is-down', down[key]);
    p.box.classList.toggle('is-up', !down[key]);
  }
  /** 칸 앞에 적은 부호(-·▼·+·▲)는 방향을 바꾸고 지운다. */
  function watchSign(input, key) {
    input.addEventListener('input', () => {
      const { sign, text } = splitSign(input.value);
      if (!sign) return;
      input.value = text;
      setDown(key, sign < 0);
    });
  }

  // 칸: inputs['kospi.close'] … 시트에는 지수·등락률만 둔다(앱 제보 39).
  const inputs = {};
  const marketSets = MARKETS.map(([key, name]) => {
    for (const field of FORM_INDEX_FIELDS) inputs[`${key}.${field}`] = numIn('0.00');
    const box = (field, label) => fieldBox(`${key}.${field}`, label, inputs[`${key}.${field}`], { cls: 'mj-signed' });
    const pick = upDown(`${name} 오르내림`, '▲ 상승', '▼ 하락', (d) => setDown(key, d));
    watchSign(inputs[`${key}.change_pct`], key);
    const set = h(
      'fieldset',
      { class: 'mj-set mj-market', 'data-market': key },
      h('legend', { class: 'mj-legend' }, name),
      pick.group,
      h('div', { class: 'mj-grid mj-grid-2' }, box('close', '지수'), box('change_pct', '등락률(%)')),
    );
    pickers[key] = { ...pick, box: set };
    return set;
  });
  inputs.today_profit = numIn('0');
  inputs.total_profit = numIn('0');
  const profitBox = (key, label) => {
    const pick = upDown(`${label} 수익·손실`, '수익', '손실', (d) => setDown(key, d));
    watchSign(inputs[key], key);
    const el = fieldBox(key, `${label}(원)`, inputs[key], { before: pick.group, cls: 'mj-profit-field' });
    pickers[key] = { ...pick, box: el };
    return el;
  };
  // 누적 수익(앱 제보 40): 고르기 없이 부호를 그대로 적는다. 글자색은 적은 값의 부호를 따른다.
  const totalBox = fieldBox('total_profit', '누적 수익(원)', inputs.total_profit, {
    hint: '손실이면 앞에 - 를 붙이세요.',
    cls: 'mj-profit-field',
  });
  const paintTotal = () => {
    const n = parseSignedWon(inputs.total_profit.value);
    totalBox.classList.toggle('is-up', n > 0);
    totalBox.classList.toggle('is-down', n < 0);
  };
  inputs.total_profit.addEventListener('input', paintTotal);
  const profitSet = h(
    'fieldset',
    { class: 'mj-set mj-profit-set' },
    h('legend', { class: 'mj-legend' }, PROFIT_LABEL),
    h('p', { class: 'field-hint' }, PROFIT_HINT),
    profitBox('today_profit', '오늘의 손익'),
    totalBox,
  );
  for (const key of SIGN_KEYS) setDown(key, false);
  const memoIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000 });

  // 캡처(앱 제보 42): 이 시트에서 새로 올린 것만 보인다. 기존 일지의 캡처는 숨긴 채 그대로 남는다.
  let added = [];
  let uploading = 0;
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const uploadBtn = h('button', { type: 'button', class: 'btn btn-block mj-upload' }, '캡처 올리기');
  const thumbList = h('ul', { class: 'mj-edit-thumbs', hidden: true });
  const captureNote = h('p', { class: 'field-hint', role: 'status' });
  const captureSet = h(
    'fieldset',
    { class: 'mj-set mj-capture' },
    h('legend', { class: 'mj-legend' }, '캡처'),
    h('p', { class: 'field-hint' }, '투자 현황 캡처를 올리면 지수·등락률·손익·누적 수익과 날짜를 읽어 빈 칸에 채웁니다. 캡처 보관함에도 함께 들어갑니다.'),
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
    h('div', { class: 'sheet-head' }, title, h('p', { class: 'hint' }, '지수와 수익은 아는 것만 적어도 됩니다. 오르내림과 오늘의 수익·손실은 단추로 고릅니다.')),
    form,
  );

  // ----- 값 채우기 -----

  function fill(data) {
    for (const [key] of MARKETS) {
      const ix = data && data[key] && typeof data[key] === 'object' ? data[key] : {};
      for (const field of FORM_INDEX_FIELDS) inputs[`${key}.${field}`].value = inputText(ix[field], field, { unsigned: DIRECTED_FIELDS.includes(field) });
      setDown(key, isDownIndex(ix));
    }
    inputs.today_profit.value = inputText(data ? data.today_profit : null, 'today_profit', { unsigned: true });
    setDown('today_profit', Boolean(data) && isNum(data.today_profit) && data.today_profit < 0);
    inputs.total_profit.value = inputText(data ? data.total_profit : null, 'total_profit');
    paintTotal();
    memoIn.value = data && typeof data.memo === 'string' ? data.memo : '';
  }

  function showMode() {
    title.textContent = loaded ? '시장 일지 고치기' : '시장 일지 기록';
    deleteBtn.hidden = !loaded;
  }

  // ----- 날짜를 바꾸면 그 날짜의 일지를 읽는다 -----

  async function loadDate(day, { force = false } = {}) {
    loadToken += 1;
    const mine = loadToken;
    dateNote.textContent = '';
    if (!isValidYmd(day)) return;
    let found = null;
    try {
      found = await fetchJournalEntry(day);
    } catch {
      if (mine === loadToken) dateNote.textContent = '이 날짜의 일지를 읽지 못했습니다. 저장할 때 다시 읽어 봅니다.';
      return;
    }
    if (mine !== loadToken || !open) return;
    known = { date: day, entry: found };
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

  // ----- 캡처 올리기(앱 제보 42) -----

  function renderThumbs() {
    thumbList.replaceChildren(
      ...added.map((asset, i) =>
        h(
          'li',
          { class: 'mj-edit-thumb' },
          h('img', { class: 'mj-thumb-img', src: thumbUrl(asset), alt: `올린 캡처 ${i + 1}` }),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-icon mj-thumb-remove',
              'aria-label': `캡처 ${i + 1} 빼기`,
              onclick: () => {
                added = added.filter((a) => a.id !== asset.id);
                renderThumbs();
              },
            },
            '×',
          ),
        ),
      ),
    );
    thumbList.hidden = !added.length;
    uploadBtn.disabled = saving || added.length + uploading >= MAX_ASSETS;
  }

  /** 읽은 값을 보이는 빈 칸에만 넣는다. 넣은 칸 수. 음수로 읽은 등락률·오늘의 손익은 하락·손실로 바꾼다. */
  function fillEmpty(read) {
    const { values, downs } = suggestToForm(read);
    let count = 0;
    for (const [key, text] of Object.entries(values)) {
      const input = inputs[key];
      if (!input || input.value.trim()) continue;
      input.value = text;
      const signKey = key.includes('.') ? key.split('.')[0] : key;
      if (key.endsWith('.change_pct') || key === 'today_profit') setDown(signKey, Boolean(downs[signKey]));
      count += 1;
    }
    paintTotal();
    return count;
  }

  uploadBtn.addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', async () => {
    const files = Array.from(fileIn.files || []).slice(0, Math.max(0, MAX_ASSETS - added.length - uploading));
    fileIn.value = '';
    if (!files.length) return;
    const day = isValidYmd(dateIn.value) ? dateIn.value : todayYmd();
    uploading += files.length;
    renderThumbs();
    captureNote.textContent = `캡처 ${files.length}장을 올리는 중…`;
    const fresh = [];
    for (const file of files) {
      try {
        const res = await uploadFile(file, { ...UPLOAD_META, dates: [day] });
        const asset = (Array.isArray(res.items) && res.items[0]) || (Array.isArray(res.duplicates) && res.duplicates[0]) || null;
        if (asset && typeof asset.id === 'string' && !added.some((a) => a.id === asset.id)) {
          added.push(asset);
          fresh.push(asset);
        }
      } catch (err) {
        captureNote.textContent = `캡처를 올리지 못했습니다. ${err.message}`;
      } finally {
        uploading -= 1;
        if (open) renderThumbs();
      }
    }
    if (!open || !fresh.length) return;
    bumpData();
    captureNote.textContent = '캡처에서 지수와 수익을 읽는 중…';
    let filled = 0;
    let anyRead = false;
    for (const asset of fresh) {
      const done = await waitAnalysis(asset.id, () => open);
      if (!open) return;
      if (!done || !done.analysis || done.analysis.state !== 'done') continue;
      let read;
      try {
        read = await api.journalSuggest(asset.id);
      } catch {
        continue; // 읽기는 가능한 만큼만 한다. 실패하면 직접 입력한다.
      }
      if (!open) return;
      anyRead = true;
      // 읽은 날짜: 새 일지이고 아직 아무 칸도 손대지 않았을 때만 그 날짜로 옮긴다(옮긴 날짜에 일지가 있으면 불러온다).
      const readDate = suggestToForm(read).date;
      if (readDate && readDate !== dateIn.value && !loaded && snapshot() === initial) {
        dateIn.value = readDate;
        await loadDate(readDate, { force: true });
        if (!open) return;
        filled += dateIn.value === readDate ? 1 : 0;
      }
      filled += fillEmpty(read);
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
    JSON.stringify([
      dateIn.value,
      ...Object.values(inputs).map((input) => input.value.replace(/[\s,]/g, '')),
      SIGN_KEYS.map((key) => Boolean(down[key])),
      memoIn.value,
    ]);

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

  function collect(previous) {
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
    // 방향 칸: 부호 없는 수에 고른 방향을 붙인다. 그래도 부호가 남아 있으면(붙여 넣기 등) 그 부호를 따른다.
    const directed = (key, signKey, opts) => {
      const n = read(key, opts);
      if (n === null || Number.isNaN(n)) return n;
      if (n < 0) setDown(signKey, true);
      return withDirection(n, down[signKey]);
    };
    for (const [key] of MARKETS) {
      body[key] = {
        close: read(`${key}.close`, { positive: true }),
        change_pct: directed(`${key}.change_pct`, key),
      };
    }
    body.today_profit = directed('today_profit', 'today_profit', { kind: 'won', integer: true });
    const total = read('total_profit', { kind: 'won', integer: true });
    body.total_profit = total === 0 ? 0 : total;
    body.memo = memoIn.value.trim() || null;
    if (errors.length) return { errors };
    // 숨긴 값(전일 대비·순매수·캡처)은 이 날짜의 기존 일지에서 그대로 옮기고, 새로 올린 캡처를 잇는다(앱 제보 39·42).
    const full = withHiddenValues(body, previous, down, added.map((a) => a.id));
    if (full.asset_ids.length > MAX_ASSETS) {
      return { errors: [['form', `캡처는 한 일지에 ${MAX_ASSETS}장까지 붙일 수 있습니다. 올린 캡처를 몇 장 빼 주세요.`]] };
    }
    const empty =
      MARKETS.every(([key]) => INDEX_FIELDS.every((field) => full[key][field] === null)) &&
      full.today_profit === null &&
      full.total_profit === null &&
      !full.memo &&
      !full.asset_ids.length;
    if (empty) return { errors: [['form', '기록할 내용을 하나 이상 입력해 주세요.']] };
    return { body: full };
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
  const isDirty = () => initial !== null && (snapshot() !== initial || added.length > 0);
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
        message: '저장하지 않은 시장 일지 내용은 사라집니다.',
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
      formMsg.textContent = '캡처를 올리는 중입니다. 다 올라간 뒤 저장을 누르세요.';
      return;
    }
    const day = dateIn.value;
    saving = true;
    setBusy(true, '저장하는 중…');
    // 이 날짜의 기존 일지를 서버에서 확인하지 못했으면 다시 읽는다. 못 읽으면 숨긴 값을 지우지 않도록 저장하지 않는다.
    let previous;
    try {
      previous = isValidYmd(day) ? await confirmedEntry(day, known, fetchJournalEntry) : null;
    } catch (err) {
      vibrate([15, 60, 15]);
      saving = false;
      setBusy(false);
      formMsg.textContent =
        err && (err.status === 404 || err.status === 405)
          ? '이 서버는 아직 시장 일지를 지원하지 않습니다. 서버를 0.22.0 이상으로 올리면 쓸 수 있습니다.'
          : '이 날짜의 기존 일지를 확인하지 못해 저장하지 않았습니다. 연결을 확인한 뒤 저장을 다시 누르세요.';
      return;
    }
    if (isValidYmd(day)) {
      known = { date: day, entry: previous };
      loaded = previous;
      showMode();
    }
    const result = collect(previous);
    if (result.errors) {
      vibrate([15, 60, 15]);
      saving = false;
      setBusy(false);
      for (const [key, message] of result.errors) if (!setError(key, message)) formMsg.textContent = message;
      focusField(result.errors[0][0]);
      return;
    }
    try {
      const saved = await api.putJournal(day, result.body);
      bumpData();
      close();
      toast(loaded ? '시장 일지를 고쳤습니다' : '시장 일지를 기록했습니다', { tone: 'success' });
      if (onSaved) onSaved(saved);
    } catch (err) {
      vibrate([15, 60, 15]);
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
      vibrate([15, 60, 15]);
      saving = false;
      setBusy(false);
      formMsg.textContent = err.message;
    }
  });

  focusSheetStart(title, null);
  return close;
}
