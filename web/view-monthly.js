// 월별 투자수익(0.23.0, 앱 제보 44): 달마다 한 건, 증권 앱의 월별 투자수익을 옮겨 적는 참고 기록이다.
// 목록(#/monthly)은 해별 묶음과 그해 합계, 시트는 달·금액(부호 그대로)·메모·캡처 한 장. 실현손익 합계에 더하지 않는다.
// 해 고르기·순서(0.23.5, 앱 제보 50): 해가 둘 이상이면 해 칩으로 한 해씩(기본은 가장 늦은 해) 보이고,
// 시장 일지와 같은 '최신순 ↓ / 오래된순 ↑' 단추로 달과 해 칩의 차례를 바꾼다. 순서는 주소 order=asc와 이 기기에 기억한다.

import { h, uid } from './dom.js';
import { api, uploadFile } from './api.js';
import { bumpData } from './state.js';
import { icon } from './icons.js';
import { confirmDialog, focusSheetStart, openModal, toast } from './components.js';
import { formatPnl, groupDigits, isNum, thumbUrl } from './format.js';
import { formatMonth, parseMonth, todayYmd } from './dates.js';
import { parseSignedWon } from './journal.js';

const UPLOAD_META = { kind: 'memo', tags: ['월별 투자수익'], title: '월별 투자수익 캡처' };
const ANALYSIS_WAIT_MS = 40000;
const UNSUPPORTED = '이 서버는 아직 월별 투자수익을 지원하지 않습니다. 서버를 0.23.0 이상으로 올리면 쓸 수 있습니다.';
const ORDERS = ['desc', 'asc'];
const ORDER_TEXT = { desc: '최신순', asc: '오래된순' };
const ORDER_KEY = 'moa-monthly-order';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 달 글자 → 'YYYY-MM'. 2026-12·2026.12·2026/12·2026년 12월을 받는다. 못 읽으면 null. */
export function normalizeMonth(text) {
  const m = /^\s*(\d{4})\s*(?:[-./]|년)\s*(\d{1,2})\s*월?\s*$/.exec(String(text || ''));
  if (!m) return null;
  const month = `${m[1]}-${m[2].padStart(2, '0')}`;
  const p = parseMonth(month);
  return p && p.y >= 1900 ? month : null;
}

/** 저장된 금액 → 칸 글자(부호 그대로, 0은 0). */
export function amountText(n) {
  return isNum(n) ? `${n < 0 ? '-' : ''}${groupDigits(n)}` : '';
}

/** 목록 항목 → 해별 묶음 [{year, amount, count, items}] (받은 순서 그대로). */
export function groupByYear(items) {
  const groups = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.month !== 'string' || !isNum(item.amount)) continue;
    const year = Number(item.month.slice(0, 4));
    let group = groups[groups.length - 1];
    if (!group || group.year !== year) {
      group = { year, amount: 0, count: 0, items: [] };
      groups.push(group);
    }
    group.amount += item.amount;
    group.count += 1;
    group.items.push(item);
  }
  return groups;
}

/** 볼 순서: 주소에 적힌 값, 없으면 이 기기에 기억한 값, 그것도 없으면 최신순. */
export function monthlyOrder(asked, stored) {
  if (ORDERS.includes(asked)) return asked;
  return ORDERS.includes(stored) ? stored : 'desc';
}

/** 월별 투자수익 주소. 오래된순일 때만 order=asc, 고른 해가 있으면 year를 싣는다. */
export function monthlyHash(order, year = null) {
  const q = new URLSearchParams();
  if (order === 'asc') q.set('order', 'asc');
  if (year) q.set('year', String(year));
  const text = q.toString();
  return text ? `#/monthly?${text}` : '#/monthly';
}

/** 목록 항목 → 순서(desc|asc)대로 늘어선 해별 묶음. 해 안의 달과 해의 차례가 모두 그 순서를 따른다. */
export function orderedYears(items, order) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item.month === 'string');
  list.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  if (order !== 'asc') list.reverse();
  return groupByYear(list);
}

/** 보일 해: 주소의 해가 있으면 그해, 없거나 기록이 없는 해면 가장 늦은 해. 묶음이 없으면 null. */
export function pickYear(groups, asked) {
  if (!Array.isArray(groups) || !groups.length) return null;
  const years = groups.map((group) => group.year);
  const want = Number(asked);
  if (/^\d{4}$/.test(String(asked || '')) && years.includes(want)) return want;
  return Math.max(...years);
}

function rememberedOrder() {
  try {
    return localStorage.getItem(ORDER_KEY);
  } catch {
    return null;
  }
}

function rememberOrder(value) {
  if (!ORDERS.includes(value)) return;
  try {
    localStorage.setItem(ORDER_KEY, value);
  } catch {
    // 저장소를 못 써도 주소의 값으로 그대로 동작한다.
  }
}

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

/** 서버의 그달 기록. 없으면 null, 읽지 못하면 예외. */
async function fetchMonthly(month) {
  try {
    return await api.getMonthly(month);
  } catch (err) {
    // 옛 서버의 404(경로 없음)와 구별한다: 기록이 없다는 답만 '없음'으로 본다.
    if (err && err.status === 404 && err.message === '월별 투자수익 기록을 찾을 수 없습니다.') return null;
    throw err;
  }
}

// ---------- 입력·고치기 시트 ----------

/** month가 있으면 그달(없으면 이번 달)로 연다. record를 주면 그 기록을 바로 고친다. onSaved(record), onDeleted(month). */
export function openMonthlyDialog({ month = null, record = null, onSaved, onDeleted } = {}) {
  const titleId = uid('dlg');
  let saving = false;
  let asking = false;
  let open = true;
  let loaded = record && normalizeMonth(record.month) ? record : null;
  let known = loaded ? { month: loaded.month, record: loaded } : null;
  let loadToken = 0;
  let asset = null;
  let uploading = false;

  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' });
  const monthIn = h('input', { type: 'month', class: 'input', required: true, min: '1900-01', max: '9999-12', placeholder: '2026-12', id: uid('mp') });
  monthIn.value = loaded ? loaded.month : normalizeMonth(month) || todayYmd().slice(0, 7);
  const monthNote = h('p', { class: 'field-hint', role: 'status' });
  const monthMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const amountIn = h('input', { type: 'text', class: 'input num-input', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', id: uid('mp') });
  const amountMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const amountBox = h(
    'div',
    { class: 'field mj-profit-field', 'data-field': 'amount' },
    h('label', { class: 'field-label', for: amountIn.id }, '투자수익(원)'),
    amountIn,
    h('p', { class: 'field-hint' }, '손실이면 앞에 - 를 붙이세요. 1.5억·300만처럼 적어도 됩니다.'),
    amountMsg,
  );
  const paintAmount = () => {
    const n = parseSignedWon(amountIn.value);
    amountBox.classList.toggle('is-up', n > 0);
    amountBox.classList.toggle('is-down', n < 0);
  };
  amountIn.addEventListener('input', () => {
    amountMsg.textContent = '';
    paintAmount();
  });
  const memoIn = h('textarea', { class: 'input', rows: 2, maxlength: 1000, id: uid('mp') });

  const fileIn = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const uploadBtn = h('button', { type: 'button', class: 'btn btn-block mj-upload' }, '캡처 올리기');
  const thumbList = h('ul', { class: 'mj-edit-thumbs', hidden: true });
  const captureNote = h('p', { class: 'field-hint', role: 'status' });

  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger btn-block', hidden: true }, '이 달의 기록 지우기');
  const fieldset = h(
    'fieldset',
    { class: 'fieldset' },
    h('div', { class: 'field', 'data-field': 'month' }, h('label', { class: 'field-label', for: monthIn.id }, '달'), monthIn, monthNote, monthMsg),
    h(
      'fieldset',
      { class: 'mj-set mj-capture' },
      h('legend', { class: 'mj-legend' }, '캡처'),
      h('p', { class: 'field-hint' }, '증권 앱의 월별 투자수익 화면을 올리면 달과 금액을 읽어 빈 칸에 채웁니다(수익률 %는 적지 않습니다).'),
      thumbList,
      uploadBtn,
      fileIn,
      captureNote,
    ),
    amountBox,
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: memoIn.id }, '메모'), memoIn),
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
    { class: 'dialog dialog-sheet trade-sheet monthly-sheet', 'aria-labelledby': titleId },
    h('div', { class: 'sheet-head' }, title, h('p', { class: 'hint' }, '증권 앱이 보여 주는 그달의 투자수익을 옮겨 적는 참고 기록입니다. 실현손익 합계에 더하지 않습니다.')),
    form,
  );

  function renderThumb() {
    thumbList.replaceChildren(
      ...(asset
        ? [
            h(
              'li',
              { class: 'mj-edit-thumb' },
              h('img', { class: 'mj-thumb-img', src: thumbUrl(asset), alt: '붙인 캡처' }),
              h('button', { type: 'button', class: 'btn btn-icon mj-thumb-remove', 'aria-label': '캡처 빼기', onclick: () => { asset = null; renderThumb(); } }, '×'),
            ),
          ]
        : []),
    );
    thumbList.hidden = !asset;
    uploadBtn.textContent = asset ? '캡처 바꾸기' : '캡처 올리기';
    uploadBtn.disabled = saving || uploading;
  }

  function fill(data) {
    amountIn.value = data ? amountText(data.amount) : '';
    memoIn.value = data && typeof data.memo === 'string' ? data.memo : '';
    asset = data && data.asset && typeof data.asset.id === 'string' ? data.asset : null;
    paintAmount();
    renderThumb();
  }

  function showMode() {
    title.textContent = loaded ? '월별 투자수익 고치기' : '월별 투자수익 기록';
    deleteBtn.hidden = !loaded;
  }

  const snapshot = () => JSON.stringify([monthIn.value, amountIn.value.replace(/[\s,]/g, ''), memoIn.value, asset ? asset.id : null]);
  let initial = null;

  async function loadMonth(value, { force = false } = {}) {
    loadToken += 1;
    const mine = loadToken;
    monthNote.textContent = '';
    monthMsg.textContent = '';
    const m = normalizeMonth(value);
    if (!m) return;
    let found;
    try {
      found = await fetchMonthly(m);
    } catch {
      if (mine === loadToken) monthNote.textContent = '이 달의 기록을 읽지 못했습니다. 저장할 때 다시 확인합니다.';
      return;
    }
    if (mine !== loadToken || !open) return;
    known = { month: m, record: found };
    const clean = force || snapshot() === initial;
    loaded = found;
    if (clean) {
      const keepAsset = asset;
      fill(found);
      if (!found && keepAsset) {
        asset = keepAsset;
        renderThumb();
      }
      initial = snapshot();
    } else if (found) {
      monthNote.textContent = '이 달에는 이미 기록이 있습니다. 저장하면 지금 입력한 내용으로 바꿉니다.';
    }
    showMode();
  }
  monthIn.addEventListener('change', () => loadMonth(monthIn.value));

  uploadBtn.addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', async () => {
    const file = fileIn.files && fileIn.files[0];
    fileIn.value = '';
    if (!file) return;
    const m = normalizeMonth(monthIn.value);
    uploading = true;
    renderThumb();
    captureNote.textContent = '캡처를 올리는 중…';
    let fresh = null;
    try {
      const res = await uploadFile(file, { ...UPLOAD_META, ...(m ? { dates: [`${m}-01`] } : {}) });
      fresh = (Array.isArray(res.items) && res.items[0]) || (Array.isArray(res.duplicates) && res.duplicates[0]) || null;
    } catch (err) {
      captureNote.textContent = `캡처를 올리지 못했습니다. ${err.message}`;
    } finally {
      uploading = false;
    }
    if (!open) return;
    if (!fresh || typeof fresh.id !== 'string') {
      renderThumb();
      return;
    }
    asset = fresh;
    renderThumb();
    bumpData();
    captureNote.textContent = '캡처에서 달과 금액을 읽는 중…';
    const done = await waitAnalysis(fresh.id, () => open);
    if (!open) return;
    let read = null;
    if (done && done.analysis && done.analysis.state === 'done') {
      try {
        read = await api.monthlySuggest(fresh.id);
      } catch {
        read = null;
      }
    }
    if (!open) return;
    if (!read) {
      captureNote.textContent = '자동으로 읽지 못했어요. 직접 입력해 주세요.';
      return;
    }
    let filled = 0;
    const readMonth = normalizeMonth(read.month);
    const untouched = !amountIn.value.trim() && !memoIn.value.trim() && !loaded;
    if (readMonth && readMonth !== monthIn.value && untouched) {
      monthIn.value = readMonth;
      await loadMonth(readMonth, { force: true });
      if (!open) return;
      asset = fresh;
      renderThumb();
      filled += 1;
    }
    if (isNum(read.amount) && !amountIn.value.trim()) {
      amountIn.value = amountText(read.amount);
      paintAmount();
      filled += 1;
    }
    captureNote.textContent = filled
      ? `캡처에서 읽은 값 ${filled}칸을 채웠어요. 맞는지 확인해 주세요.`
      : '캡처에서 새로 채울 값을 찾지 못했어요. 직접 입력해 주세요.';
  });

  function setBusy(busy, label) {
    fieldset.disabled = busy;
    saveBtn.disabled = busy;
    cancelBtn.disabled = busy;
    deleteBtn.disabled = busy;
    saveBtn.textContent = busy && label ? label : '저장';
  }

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
  if (!loaded) loadMonth(monthIn.value);

  async function requestClose() {
    if (saving) return;
    if (isDirty()) {
      if (asking) return;
      asking = true;
      const ok = await confirmDialog({
        title: '입력한 내용을 버릴까요?',
        message: '저장하지 않은 월별 투자수익 내용은 사라집니다.',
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
    formMsg.textContent = '';
    monthMsg.textContent = '';
    amountMsg.textContent = '';
    if (uploading) {
      formMsg.textContent = '캡처를 올리는 중입니다. 다 올라간 뒤 저장을 누르세요.';
      return;
    }
    const m = normalizeMonth(monthIn.value);
    const n = parseSignedWon(amountIn.value);
    if (!m) monthMsg.textContent = '달을 고르세요(예: 2026-12).';
    if (n === null) amountMsg.textContent = '투자수익을 입력하세요. 손실이면 앞에 - 를 붙입니다.';
    else if (Number.isNaN(n)) amountMsg.textContent = '숫자만 넣으세요. 앞에 - 를 붙일 수 있습니다.';
    else if (!Number.isInteger(n)) amountMsg.textContent = '원 단위까지만 넣으세요.';
    if (!m || n === null || Number.isNaN(n) || !Number.isInteger(n)) {
      (m ? amountIn : monthIn).focus();
      return;
    }
    saving = true;
    setBusy(true, '저장하는 중…');
    // 그달에 시트가 불러오지 않은 기록이 있으면 바꿀지 먼저 묻는다(메모·캡처를 모르고 덮지 않게).
    let existing;
    try {
      existing = known && known.month === m ? known.record : await fetchMonthly(m);
    } catch (err) {
      saving = false;
      setBusy(false);
      formMsg.textContent = err && err.status === 405 ? UNSUPPORTED : '이 달의 기존 기록을 확인하지 못해 저장하지 않았습니다. 연결을 확인한 뒤 다시 누르세요.';
      return;
    }
    known = { month: m, record: existing };
    if (existing && !(loaded && loaded.month === m)) {
      const ok = await confirmDialog({
        title: `${formatMonth(m)}에는 이미 기록이 있습니다`,
        message: `저장된 ${formatPnl(existing.amount).text}을(를) 지금 입력한 내용으로 바꿀까요?`,
        confirmLabel: '바꾸기',
      });
      if (!ok) {
        saving = false;
        setBusy(false);
        return;
      }
    }
    const body = { amount: n === 0 ? 0 : n, memo: memoIn.value.trim() || null, asset_id: asset ? asset.id : null };
    try {
      const saved = await api.putMonthly(m, body);
      bumpData();
      close();
      toast(existing ? '월별 투자수익을 고쳤습니다' : '월별 투자수익을 기록했습니다');
      if (onSaved) onSaved(saved);
    } catch (err) {
      saving = false;
      setBusy(false);
      if (err.status === 404 || err.status === 405) formMsg.textContent = UNSUPPORTED;
      else if (err.status === 422 && err.field === 'amount') amountMsg.textContent = err.message;
      else if (err.status === 422 && err.field === 'month') monthMsg.textContent = err.message;
      else formMsg.textContent = err.message;
    }
  });

  deleteBtn.addEventListener('click', async () => {
    if (saving || !loaded) return;
    const m = loaded.month;
    const ok = await confirmDialog({
      title: `${formatMonth(m)} 투자수익 기록을 지울까요?`,
      message: '지우면 되돌릴 수 없습니다. 붙인 캡처는 캡처 보관함에 남습니다.',
      confirmLabel: '지우기',
      danger: true,
    });
    if (!ok || saving) return;
    saving = true;
    setBusy(true, '지우는 중…');
    try {
      await api.deleteMonthly(m);
      bumpData();
      close();
      toast('월별 투자수익 기록을 지웠습니다');
      if (onDeleted) onDeleted(m);
    } catch (err) {
      saving = false;
      setBusy(false);
      formMsg.textContent = err.message;
    }
  });

  focusSheetStart(title, null);
  return close;
}

// ---------- 목록 화면 ----------

function monthRow(item, onEdit) {
  const p = parseMonth(item.month);
  const pnl = formatPnl(item.amount);
  return h(
    'li',
    { class: 'mp-row', 'data-month': item.month },
    h(
      'div',
      { class: 'mp-row-main' },
      h('span', { class: 'mp-month' }, p ? `${p.m}월` : item.month),
      h('span', { class: `mp-amount num ${pnl.cls}` }, pnl.text),
      h('button', { type: 'button', class: 'btn btn-small', 'aria-label': `${formatMonth(item.month)} 투자수익 고치기`, onclick: () => onEdit(item) }, '고치기'),
    ),
    typeof item.memo === 'string' && item.memo ? h('p', { class: 'mj-memo' }, item.memo) : null,
  );
}

export async function renderMonthly(container, route, ctx) {
  const params = route && route.params ? route.params : new URLSearchParams();
  const asked = ORDERS.includes(params.get('order')) ? params.get('order') : null;
  let order = monthlyOrder(asked, rememberedOrder());
  if (asked) rememberOrder(asked);
  let askedYear = params.get('year');
  const reload = () => ctx.reload();
  const edit = (record) => openMonthlyDialog({ record, onSaved: reload, onDeleted: reload });
  const content = h('div', { class: 'mp-content' }, h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));
  container.replaceChildren(
    h(
      'section',
      { class: 'view monthly-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '월별 투자수익'),
      ),
      h(
        'section',
        { class: 'card mj-intro' },
        h('p', { class: 'hint' }, '증권 앱이 보여 주는 달마다의 투자수익을 적어 둡니다. 실현손익과 따로 두는 참고 기록입니다.'),
        h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => openMonthlyDialog({ onSaved: reload, onDeleted: reload }) }, '월별 투자수익 기록'),
        h('a', { class: 'btn btn-block', href: '#/journal' }, '시장 일지 보기'),
      ),
      content,
    ),
  );
  if (ctx.setRefresher) ctx.setRefresher(null);

  let res;
  try {
    res = await api.listMonthly({ order: 'desc' });
  } catch (err) {
    const unsupported = err.status === 404 || err.status === 405;
    content.replaceChildren(
      h('p', { class: 'list-status', role: 'status' }, unsupported ? UNSUPPORTED : `월별 투자수익을 불러오지 못했습니다. ${err.message}`),
      unsupported ? null : h('button', { type: 'button', class: 'btn', onclick: reload }, '다시 시도'),
    );
    return;
  }
  const items = res && Array.isArray(res.items) ? res.items : [];
  if (!groupByYear(items).length) {
    content.replaceChildren(
      h('section', { class: 'card list-card' }, h('p', { class: 'list-status', role: 'status' }, '아직 기록이 없습니다. 위의 월별 투자수익 기록으로 첫 달을 적어 보세요.')),
    );
    return;
  }

  // 순서·해를 바꿔도 다시 받지 않고 받은 목록으로 다시 그린다. 주소만 맞춰 둔다.
  const paint = () => {
    const groups = orderedYears(items, order);
    const year = pickYear(groups, askedYear);
    const group = groups.find((g) => g.year === year);
    const nextOrder = order === 'asc' ? 'desc' : 'asc';
    const months = groups.reduce((sum, g) => sum + g.count, 0);
    const orderBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-small order-toggle',
        'aria-label': `순서: ${ORDER_TEXT[order]}. 누르면 ${ORDER_TEXT[nextOrder]}으로 바꿉니다.`,
        onclick: () => {
          // 최신순 주소에는 order가 없어 기억한 값으로 열리므로 먼저 기억한다.
          rememberOrder(nextOrder);
          order = nextOrder;
          if (ctx.replaceRoute) ctx.replaceRoute(monthlyHash(order, askedYear ? year : null));
          paint();
          content.querySelector('.order-toggle')?.focus();
        },
      },
      ORDER_TEXT[order],
      h('span', { 'aria-hidden': 'true' }, order === 'asc' ? ' ↑' : ' ↓'),
    );
    const yearChips =
      groups.length > 1
        ? h(
            'div',
            { class: 'chip-row mp-year-chips', role: 'group', 'aria-label': '해 고르기' },
            groups.map((g) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'chip-btn',
                  'data-year': String(g.year),
                  'aria-pressed': g.year === year ? 'true' : 'false',
                  onclick: () => {
                    if (g.year === year) return;
                    askedYear = String(g.year);
                    if (ctx.replaceRoute) ctx.replaceRoute(monthlyHash(order, g.year));
                    paint();
                    content.querySelector(`.mp-year-chips [data-year="${g.year}"]`)?.focus();
                  },
                },
                `${g.year}년`,
              ),
            ),
          )
        : null;
    const total = formatPnl(group.amount);
    const headId = uid('mp');
    content.replaceChildren(
      h(
        'div',
        { class: 'trades-list-head' },
        h('p', { class: 'trades-count' }, groups.length > 1 ? `${groupDigits(groups.length)}년 · ${groupDigits(months)}개월` : `${groupDigits(months)}개월`),
        orderBtn,
      ),
      ...(yearChips ? [yearChips] : []),
      h(
        'section',
        { class: 'card list-card mp-year', 'aria-labelledby': headId, 'data-year': String(group.year) },
        h(
          'div',
          { class: 'mp-year-head' },
          h('h2', { class: 'section-title', id: headId }, `${group.year}년 · ${groupDigits(group.count)}개월`),
          h('span', { class: `mp-year-total num ${total.cls}`, 'aria-label': `${group.year}년 합계 ${total.text}` }, total.text),
        ),
        h('ul', { class: 'mp-list' }, group.items.map((item) => monthRow(item, edit))),
      ),
    );
  };
  paint();
}
