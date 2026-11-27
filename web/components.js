// 여러 화면이 함께 쓰는 부품: 알림, 확인 창, 목록 편집기, 메타데이터 폼, 사진 카드, 페이지 목록.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { isValidYmd, formatDateWeekday, formatDateTime } from './dates.js';
import { analysisOf, autoFields, autoMark, isAnalyzing, textIsAuto, AUTO_TEXT_NOTE } from './analysis.js';
import {
  KINDS,
  SIDES,
  STATUSES,
  KIND_LABEL,
  SIDE_LABEL,
  STATUS_LABEL,
  normalizeName,
  foldName,
  thumbUrl,
  assetHash,
  assetName,
} from './format.js';

// ---------- 알림 ----------

let toastTimer = null;

/** 잠깐 뜨는 알림. action {label, href}을 주면 오른쪽에 링크를 붙이고 조금 더 오래 둔다. */
export function toast(message, { action = null } = {}) {
  const el = document.getElementById('toast');
  if (!el) return;
  const hide = () => {
    el.hidden = true;
    el.replaceChildren();
    el.classList.remove('has-action');
  };
  if (action && action.label && action.href) {
    const link = h('a', { class: 'toast-action', href: action.href }, action.label);
    link.addEventListener('click', () => setTimeout(hide, 0));
    el.replaceChildren(h('span', { class: 'toast-text' }, message), link);
    el.classList.add('has-action');
  } else {
    el.replaceChildren();
    el.classList.remove('has-action');
    el.textContent = message;
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, action ? 7000 : 4000);
}

// ---------- 모달 ----------

const openModals = new Set(); // close 함수
const modalDialogs = new Map(); // close 함수 → dialog
let suspended = []; // 로그인이 끊겨 잠시 내려 둔 창(연 순서)

/** 화면이 바뀔 때 열려 있는 창을 모두 닫는다(내려 둔 창도). */
export function closeModals() {
  suspended = [];
  for (const close of [...openModals]) close();
}

/**
 * 로그인이 끊겼을 때: 열린 창을 지우지 않고 내려 둔다. 모달이 로그인 화면을 가리지 않게 하고,
 * 다시 로그인하면 resumeModals()로 입력하던 그대로 다시 띄운다.
 */
export function suspendModals() {
  for (const [close, dialog] of modalDialogs) {
    if (!dialog.open || suspended.includes(close)) continue;
    suspended.push(close);
    dialog.dataset.suspended = '1';
    dialog.close();
  }
  if (suspended.length) document.body.classList.remove('no-scroll');
}

export function hasSuspendedModals() {
  return suspended.some((close) => openModals.has(close));
}

/** 내려 둔 창을 연 순서대로 다시 띄운다. */
export function resumeModals() {
  const list = suspended.filter((close) => openModals.has(close));
  suspended = [];
  for (const close of list) {
    const dialog = modalDialogs.get(close);
    delete dialog.dataset.suspended;
    try {
      dialog.showModal();
    } catch {
      close();
    }
  }
  if (openModals.size) document.body.classList.add('no-scroll');
}

/**
 * dialog를 모달로 연다. 닫는 함수를 돌려준다.
 * keepOpen(): 브라우저가 막을 수 없게 닫았을 때(사용자 동작 없이 누른 Esc·뒤로 가기) 부른다.
 * true를 돌려주면 창을 다시 연다(입력 중인 내용을 지키고 먼저 물어보기 위해).
 */
export function openModal(dialog, { onClose, keepOpen } = {}) {
  let finished = false;
  let closing = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    openModals.delete(close);
    modalDialogs.delete(close);
    dialog.remove();
    if (openModals.size === 0) document.body.classList.remove('no-scroll');
    if (onClose) onClose();
  };
  function close() {
    if (finished) return;
    closing = true;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    finish();
  }
  dialog.addEventListener('close', () => {
    if (finished) return;
    // 로그인이 끊겨 내려 둔 창은 닫힌 것이 아니다.
    if (!closing && dialog.dataset.suspended) return;
    if (!closing && keepOpen && typeof dialog.showModal === 'function' && keepOpen()) {
      try {
        dialog.showModal();
        return;
      } catch {
        // 다시 열 수 없으면 그대로 닫는다.
      }
    }
    finish();
  });
  document.body.append(dialog);
  document.body.classList.add('no-scroll');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  openModals.add(close);
  modalDialogs.set(close, dialog);
  return close;
}

/** 되돌릴 수 없는 일을 하기 전에 묻는다. 확인하면 true. */
export function confirmDialog({ title, message, confirmLabel = '확인', cancelLabel = '취소', danger = false, extra = null }) {
  return new Promise((resolve) => {
    const titleId = uid('dlg');
    let answer = false;
    const cancelBtn = h('button', { type: 'button', class: 'btn' }, cancelLabel);
    const okBtn = h('button', { type: 'button', class: danger ? 'btn btn-danger' : 'btn btn-primary' }, confirmLabel);
    const dialog = h(
      'dialog',
      { class: 'dialog', 'aria-labelledby': titleId },
      h('h2', { class: 'dialog-title', id: titleId }, title),
      message ? h('p', { class: 'dialog-text' }, message) : null,
      extra ? h('div', { class: 'dialog-extra' }, extra) : null,
      h('div', { class: 'dialog-actions' }, cancelBtn, okBtn),
    );
    const close = openModal(dialog, { onClose: () => resolve(answer) });
    cancelBtn.addEventListener('click', () => close());
    okBtn.addEventListener('click', () => {
      answer = true;
      close();
    });
    // 입력 칸이 있으면 Enter로 확인한다(한글 조합 중의 Enter는 빼고).
    if (extra && extra.matches && extra.matches('input')) {
      extra.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        okBtn.click();
      });
      extra.focus();
    } else {
      cancelBtn.focus();
    }
  });
}

// ---------- 폼 부품 ----------

function selectEl(options, value) {
  return h(
    'select',
    { class: 'input', value },
    options.map(([optionValue, label]) => h('option', { value: optionValue }, label)),
  );
}

function field(label, control, hint, mark) {
  if (!control.id) control.id = uid('f');
  return h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', for: control.id }, label, mark || null),
    control,
    hint || null,
  );
}

/**
 * 날짜·종목·태그처럼 여러 값을 넣고 빼는 편집기.
 * 값은 입력 칸의 change로 바로 들어가지 않고, '추가' 버튼(또는 Enter)으로만 들어간다.
 * mark: 제목 옆에 붙일 노드('자동' 표시).
 */
export function listEditor({ kind, label, values = [], max, maxLength = 60, datalist, placeholder, emptyText, mark, validate }) {
  let items = [...values];
  const labelId = uid('lbl');
  const inputId = uid('in');
  const isDate = kind === 'date';

  const chips = h('ul', { class: 'chips', 'aria-labelledby': labelId });
  const input = isDate
    ? h('input', { type: 'date', class: 'input', id: inputId, min: '1900-01-01', max: '9999-12-31' })
    : h('input', {
        type: 'text',
        class: 'input',
        id: inputId,
        maxlength: maxLength,
        placeholder,
        list: datalist,
        autocomplete: 'off',
        autocapitalize: 'off',
        enterkeyhint: 'done',
      });
  const addBtn = h('button', { type: 'button', class: 'btn' }, '추가');
  const msg = h('p', { class: 'field-msg', role: 'status' });
  const clearBtn = h('button', { type: 'button', class: 'btn btn-small', hidden: true }, '날짜 칸 비우기');

  function say(text, isError = false) {
    msg.textContent = text;
    msg.classList.toggle('is-error', Boolean(text) && isError);
    if (!text) clearBtn.hidden = true;
  }

  function renderChips() {
    const nodes = items.map((value) =>
      h(
        'li',
        { class: 'chip' },
        h('span', { class: 'chip-text' }, isDate ? formatDateWeekday(value) : value),
        h(
          'button',
          {
            type: 'button',
            class: 'chip-remove',
            'aria-label': `${value} 빼기`,
            onclick: () => {
              items = items.filter((item) => item !== value);
              say('');
              renderChips();
              input.focus();
            },
          },
          '×',
        ),
      ),
    );
    if (!nodes.length && emptyText) nodes.push(h('li', { class: 'chip-empty' }, emptyText));
    chips.replaceChildren(...nodes);
  }

  /** 입력 칸의 값을 목록에 넣는다. 넣었거나 이미 있으면 true. */
  function add() {
    const raw = input.value;
    if (isDate) {
      if (!raw) {
        say('날짜를 먼저 고르세요.', true);
        return false;
      }
      if (!isValidYmd(raw)) {
        say('달력에 있는 날짜를 고르세요.', true);
        return false;
      }
      if (!items.includes(raw)) {
        if (items.length >= max) {
          say(`날짜는 ${max}개까지 넣을 수 있습니다.`, true);
          return false;
        }
        items.push(raw);
        items.sort();
      }
    } else {
      const name = normalizeName(raw);
      if (!name) {
        say('이름을 입력하세요.', true);
        return false;
      }
      if ([...name].length > maxLength) {
        say(`이름은 ${maxLength}자까지 넣을 수 있습니다.`, true);
        return false;
      }
      const problem = validate ? validate(name) : null;
      if (problem) {
        say(problem, true);
        return false;
      }
      const key = foldName(name);
      if (!items.some((item) => foldName(item) === key)) {
        if (items.length >= max) {
          say(`${label}은(는) ${max}개까지 넣을 수 있습니다.`, true);
          return false;
        }
        items.push(name);
      }
    }
    input.value = '';
    say('');
    renderChips();
    return true;
  }

  addBtn.addEventListener('click', () => {
    add();
    if (!isDate) input.focus();
  });
  input.addEventListener('keydown', (event) => {
    // 한글 조합 중의 Enter는 글자 확정이므로 추가로 보지 않는다.
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    add();
  });
  clearBtn.addEventListener('click', () => {
    input.value = '';
    say('');
  });

  renderChips();

  const el = h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', id: labelId, for: inputId }, label, mark || null),
    chips,
    h('div', { class: 'adder' }, input, addBtn),
    msg,
    clearBtn,
  );

  return {
    el,
    values: () => [...items],
    /** 목록을 바꾼다. keepInput이면 입력 칸에 쓰던 값과 안내는 그대로 둔다. */
    set(next, { keepInput = false } = {}) {
      items = [...next];
      if (!keepInput) {
        input.value = '';
        say('');
      }
      renderChips();
    },
    /** 값 하나를 목록에 넣는다(이미 있으면 그대로). */
    include(value) {
      if (items.includes(value)) return;
      items.push(value);
      if (isDate) items.sort();
      renderChips();
    },
    /** 입력 칸에 아직 넣지 않은 값이 있는가 */
    pending: () => input.value.trim() !== '',
    /** 넣지 않은 값을 넣는다(종목·태그). 실패하면 false. */
    commitPending: add,
    /** 넣지 않은 날짜가 있음을 알린다. 날짜는 사용자가 직접 '추가'를 눌러야 들어간다. */
    warnPending() {
      say(`고른 날짜 ${input.value}을(를) 아직 넣지 않았습니다. ‘추가’를 누르거나 날짜 칸을 비운 뒤 다시 누르세요.`, true);
      clearBtn.hidden = false;
      addBtn.focus();
    },
  };
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

function list(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

function snapshot(asset) {
  return {
    title: text(asset.title),
    dates: list(asset.dates),
    instruments: list(asset.instruments),
    tags: list(asset.tags),
    kind: text(asset.kind) || 'other',
    side: text(asset.side) || 'none',
    status: text(asset.status) || 'needs_review',
    note: text(asset.note),
    text: text(asset.text),
  };
}

const TEXT_HINT = '사진 속 글자를 적어 두면 검색됩니다.';

/**
 * 사진 정보 수정 폼. 바뀐 필드만 PATCH로 보낸다.
 * compact: 올리기 목록의 행 안에서 쓰는 짧은 폼(제목·상태·검색용 본문 제외).
 * 자동 인식으로 채운 필드에는 제목 옆에 '자동' 표시를 붙인다.
 */
export function metaForm(asset, { compact = false, onSaved } = {}) {
  const id = asset.id;
  let current = asset;
  let base = snapshot(asset);
  let saving = false;
  let refreshedWhileSaving = false;

  const marks = {
    dates: autoMark(),
    instruments: autoMark(),
    kind: autoMark(),
    side: autoMark(),
    text: autoMark(),
  };

  const titleIn = compact
    ? null
    : h('input', { type: 'text', class: 'input', maxlength: 200, autocomplete: 'off', value: base.title });
  const dates = listEditor({
    kind: 'date',
    label: '기록 날짜',
    values: base.dates,
    max: 50,
    emptyText: '연결된 날짜가 없습니다.',
    mark: marks.dates,
  });
  const instruments = listEditor({
    kind: 'text',
    label: '종목',
    values: base.instruments,
    max: 30,
    datalist: 'dl-instruments',
    placeholder: '종목 이름',
    emptyText: '연결된 종목이 없습니다.',
    mark: marks.instruments,
  });
  const tags = listEditor({
    kind: 'text',
    label: '태그',
    values: base.tags,
    max: 30,
    datalist: 'dl-tags',
    placeholder: '태그',
    emptyText: '태그가 없습니다.',
  });
  const kindSel = selectEl(KINDS.map((key) => [key, KIND_LABEL[key]]), base.kind);
  const sideSel = selectEl(SIDES.map((key) => [key, SIDE_LABEL[key]]), base.side);
  const statusSel = compact ? null : selectEl(STATUSES.map((key) => [key, STATUS_LABEL[key]]), base.status);
  const noteIn = h('textarea', { class: 'input', rows: 3, maxlength: 5000, value: base.note });
  const textIn = compact ? null : h('textarea', { class: 'input', rows: 5, maxlength: 20000, value: base.text });
  const textHint = h('p', { class: 'field-hint' });

  const msg = h('p', { class: 'form-msg', role: 'status' });
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, '저장');

  const fields = h(
    'fieldset',
    { class: 'fieldset' },
    titleIn ? field('제목', titleIn) : null,
    dates.el,
    instruments.el,
    tags.el,
    h(
      'div',
      { class: 'field-pair' },
      field('자료 유형', kindSel, null, marks.kind),
      field('매수/매도', sideSel, null, marks.side),
    ),
    statusSel ? field('상태', statusSel) : null,
    field('메모', noteIn),
    textIn ? field('검색용 본문', textIn, textHint, marks.text) : null,
    saveBtn,
  );
  const form = h('form', { class: 'form meta-form', novalidate: true }, fields, msg);

  function renderMarks() {
    const auto = autoFields(current);
    for (const [key, mark] of Object.entries(marks)) mark.hidden = !auto.has(key);
    const autoText = textIsAuto(current);
    textHint.textContent = autoText ? AUTO_TEXT_NOTE : TEXT_HINT;
    textHint.classList.toggle('is-auto', autoText);
  }
  renderMarks();

  function say(message, isError = false) {
    msg.textContent = message;
    msg.classList.toggle('is-error', Boolean(message) && isError);
  }

  // 필드별 읽기·쓰기. 폼에 없는 필드(compact)는 빠진다.
  const controls = {
    dates: { get: () => dates.values(), set: (v) => dates.set(v, { keepInput: true }) },
    instruments: { get: () => instruments.values(), set: (v) => instruments.set(v, { keepInput: true }) },
    tags: { get: () => tags.values(), set: (v) => tags.set(v, { keepInput: true }) },
    kind: { get: () => kindSel.value, set: (v) => { kindSel.value = v; } },
    side: { get: () => sideSel.value, set: (v) => { sideSel.value = v; } },
    note: { get: () => noteIn.value, set: (v) => { noteIn.value = v; } },
  };
  if (titleIn) controls.title = { get: () => titleIn.value, set: (v) => { titleIn.value = v; } };
  if (statusSel) controls.status = { get: () => statusSel.value, set: (v) => { statusSel.value = v; } };
  if (textIn) controls.text = { get: () => textIn.value, set: (v) => { textIn.value = v; } };

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /**
   * 서버의 새 값(자동 인식 완료, 확인 처리, 후보 날짜 추가)을 폼에 반영한다.
   * 사용자가 아직 저장하지 않고 고친 칸은 그대로 두고, 손대지 않은 칸만 새 값으로 바꾼다.
   */
  function refresh(updated) {
    if (saving) {
      refreshedWhileSaving = true;
      return;
    }
    const next = snapshot(updated);
    for (const [key, control] of Object.entries(controls)) {
      if (same(control.get(), base[key]) && !same(next[key], base[key])) control.set(next[key]);
    }
    base = next;
    current = updated;
    renderMarks();
  }

  function collect() {
    const current = {
      dates: dates.values(),
      instruments: instruments.values(),
      tags: tags.values(),
      note: noteIn.value,
    };
    // 목록에 없는 값이 와서 선택이 비어 있으면 그 필드는 건드리지 않는다.
    if (kindSel.value) current.kind = kindSel.value;
    if (sideSel.value) current.side = sideSel.value;
    if (titleIn) current.title = titleIn.value.trim();
    if (statusSel && statusSel.value) current.status = statusSel.value;
    if (textIn) current.text = textIn.value;
    return current;
  }

  function apply(updated) {
    base = snapshot(updated);
    current = updated;
    if (titleIn) titleIn.value = base.title;
    dates.set(base.dates);
    instruments.set(base.instruments);
    tags.set(base.tags);
    kindSel.value = base.kind;
    sideSel.value = base.side;
    if (statusSel) statusSel.value = base.status;
    noteIn.value = base.note;
    if (textIn) textIn.value = base.text;
    renderMarks();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fields.disabled) return;
    say('');
    if (dates.pending()) {
      dates.warnPending();
      return;
    }
    for (const editor of [instruments, tags]) {
      if (editor.pending() && !editor.commitPending()) return;
    }

    const current = collect();
    const patch = {};
    for (const [key, value] of Object.entries(current)) {
      if (JSON.stringify(value) !== JSON.stringify(base[key])) patch[key] = value;
    }
    if (!Object.keys(patch).length) {
      say('바뀐 내용이 없습니다.');
      return;
    }

    fields.disabled = true;
    saving = true;
    refreshedWhileSaving = false;
    say('저장하는 중…');
    try {
      const updated = await api.patchAsset(id, patch);
      apply(updated);
      bumpData();
      say('저장했습니다.');
      if (onSaved) onSaved(updated);
    } catch (err) {
      say(err.message, true);
    } finally {
      fields.disabled = false;
      saving = false;
    }
    // 저장하는 사이에 인식이 끝났으면, 저장 응답이 그보다 오래된 값일 수 있으므로 한 번 더 읽는다.
    if (refreshedWhileSaving) {
      refreshedWhileSaving = false;
      try {
        const latest = await api.getAsset(id);
        refresh(latest);
        if (onSaved) onSaved(latest);
      } catch {
        // 다음에 화면을 열 때 다시 읽는다.
      }
    }
  });

  return {
    el: form,
    refresh,
    /** 날짜 하나를 편집 칸에 넣는다(후보 날짜를 추가한 뒤 저장하지 않은 편집과 합칠 때). */
    includeDate: (date) => dates.include(date),
  };
}

// ---------- 자동 인식 요약 ----------

/** '2026-02-02 (월) 자동 · 기아 자동 · 거래 자동 · 매수 자동' 같은 한 줄. */
export function assetSummary(asset) {
  const auto = autoFields(asset);
  const dates = list(asset.dates);
  const instruments = list(asset.instruments);
  const parts = [];
  const push = (nodes, key) => {
    if (parts.length) parts.push(' · ');
    parts.push(...nodes);
    if (key && auto.has(key)) parts.push(autoMark());
  };
  if (dates.length) push([dates.map(formatDateWeekday).join(', ')], 'dates');
  else push([h('span', { class: 'is-missing' }, '기록 날짜 없음')]);
  if (instruments.length) push([instruments.join(', ')], 'instruments');
  if (asset.kind && asset.kind !== 'other' && KIND_LABEL[asset.kind]) push([KIND_LABEL[asset.kind]], 'kind');
  if (asset.side === 'buy' || asset.side === 'sell' || asset.side === 'both') push([SIDE_LABEL[asset.side]], 'side');
  return parts;
}

/**
 * '확인' 버튼 하나(status → confirmed). 인식 중이면 누를 수 없다는 안내를 대신 보여 준다.
 * onDone(updated)는 확인에 성공했을 때 부른다.
 */
export function confirmButton(asset, { onDone, label = '확인' } = {}) {
  if (isAnalyzing(asset)) {
    return h('p', { class: 'hint' }, '인식이 끝나면 확인할 수 있습니다.');
  }
  const msg = h('span', { class: 'form-msg is-error', role: 'alert' });
  const btn = h('button', { type: 'button', class: 'btn btn-primary' }, label);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    msg.textContent = '';
    try {
      const updated = await api.patchAsset(asset.id, { status: 'confirmed' });
      bumpData();
      if (onDone) onDone(updated);
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
    }
  });
  return h('span', { class: 'confirm-box' }, btn, msg);
}

// ---------- 사진 카드와 목록 ----------

function datesText(dates) {
  const shown = dates.slice(0, 3).map(formatDateWeekday).join(' · ');
  return dates.length > 3 ? `${shown} 외 ${dates.length - 3}일` : shown;
}

/** 검색어가 들어 있는 부분을 잘라 보여 준다. 없으면 null. */
function snippet(asset, q) {
  const needle = q.trim();
  if (!needle) return null;
  const lowerNeedle = needle.toLowerCase();
  const sources = [
    ['메모', asset.note],
    ['본문', asset.text],
    ['파일명', asset.title ? asset.filename : ''],
  ];
  for (const [label, value] of sources) {
    if (typeof value !== 'string' || !value) continue;
    const lower = value.toLowerCase();
    if (lower.length !== value.length) continue;
    const at = lower.indexOf(lowerNeedle);
    if (at < 0) continue;
    const start = Math.max(0, at - 24);
    const end = Math.min(value.length, at + needle.length + 40);
    return h(
      'p',
      { class: 'asset-snippet' },
      h('span', { class: 'snippet-label' }, label),
      ' ',
      start > 0 ? '…' : '',
      value.slice(start, at),
      h('mark', null, value.slice(at, at + needle.length)),
      value.slice(at + needle.length, end),
      end < value.length ? '…' : '',
    );
  }
  return null;
}

function pills(names, className, prefix = '') {
  const nodes = names.slice(0, 4).map((name) => h('span', { class: className }, `${prefix}${name}`));
  if (names.length > 4) nodes.push(h('span', { class: 'pill pill-more' }, `+${names.length - 4}`));
  return nodes;
}

/**
 * 목록의 사진 한 줄. 누르면 상세로 간다.
 * confirmable: 카드에서 바로 '확인'(status → confirmed). onConfirmed(updated)를 부른다.
 */
export function assetCard(asset, opts = {}) {
  const { q = '', showUpload = false, confirmable = false, onConfirmed, justConfirmed = false } = opts;
  const auto = autoFields(asset);
  const analysis = analysisOf(asset);
  const img = h('img', {
    class: 'thumb',
    src: thumbUrl(asset),
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    width: 84,
    height: 112,
  });
  img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });

  const dates = list(asset.dates);
  const instruments = list(asset.instruments);
  const tags = list(asset.tags);

  const mark = (key) => (auto.has(key) ? autoMark() : null);

  const badges = [];
  if (asset.kind !== 'other' && KIND_LABEL[asset.kind]) {
    badges.push(h('span', { class: 'badge' }, KIND_LABEL[asset.kind], mark('kind')));
  }
  if (asset.side === 'buy') badges.push(h('span', { class: 'badge badge-buy' }, SIDE_LABEL.buy, mark('side')));
  if (asset.side === 'sell') badges.push(h('span', { class: 'badge badge-sell' }, SIDE_LABEL.sell, mark('side')));
  if (asset.side === 'both') badges.push(h('span', { class: 'badge' }, SIDE_LABEL.both, mark('side')));
  if (asset.status === 'needs_review') badges.push(h('span', { class: 'badge badge-warn' }, STATUS_LABEL.needs_review));
  if (analysis && (analysis.state === 'pending' || analysis.state === 'running')) {
    badges.push(h('span', { class: 'badge badge-info' }, '인식 중…'));
  } else if (analysis && analysis.state === 'failed') {
    badges.push(h('span', { class: 'badge badge-warn' }, '인식 실패'));
  }

  const uploaded = showUpload ? formatDateTime(asset.uploaded_at) : '';
  const instPills = pills(instruments, 'pill pill-inst');
  if (instPills.length && auto.has('instruments')) instPills.push(autoMark());
  const names = [...instPills, ...pills(tags, 'pill', '#')];

  const body = h(
    'div',
    { class: 'asset-body' },
    h('p', { class: 'asset-title' }, assetName(asset)),
    dates.length
      ? h('p', { class: 'asset-dates' }, datesText(dates), mark('dates'))
      : h('p', { class: 'asset-dates is-missing' }, '기록 날짜 없음'),
    uploaded ? h('p', { class: 'asset-sub' }, `올린 시각 ${uploaded}`) : null,
    names.length ? h('p', { class: 'pill-row' }, names) : null,
    badges.length ? h('p', { class: 'badge-row' }, badges) : null,
    snippet(asset, q),
  );

  const li = h('li', { class: 'asset' }, h('a', { class: 'asset-link', href: assetHash(asset.id) }, img, body));

  if (justConfirmed) {
    li.append(h('div', { class: 'asset-actions' }, h('p', { class: 'done-note', role: 'status' }, '확인했습니다.')));
  } else if (confirmable && asset.status === 'needs_review') {
    li.append(
      h(
        'div',
        { class: 'asset-actions' },
        confirmButton(asset, {
          onDone: (updated) => {
            const next = assetCard(updated, { ...opts, justConfirmed: true });
            li.replaceWith(next);
            const link = next.querySelector('.asset-link');
            if (link) link.focus();
            if (onConfirmed) onConfirmed(updated);
          },
        }),
      ),
    );
  }
  return li;
}

const PAGE_SIZE = 60;

/**
 * 조건에 맞는 사진을 60장씩 불러와 붙이는 목록.
 * groupBy(asset) → {key, label}을 주면 같은 key끼리 제목 아래에 묶는다(서버 정렬 순서 유지).
 */
export function assetPager({ query, card, groupBy, renderEmpty, onFirst }) {
  const body = h('div', { class: 'pager-body' });
  const status = h('p', { class: 'list-status', role: 'status' });
  const retryBtn = h('button', { type: 'button', class: 'btn', hidden: true }, '다시 시도');
  const moreBtn = h('button', { type: 'button', class: 'btn btn-block', hidden: true }, '더 보기');
  const el = h('div', { class: 'pager' }, body, status, retryBtn, moreBtn);

  let offset = 0;
  let total = null;
  let busy = false;
  let listEl = null;
  let groupKey;

  // 카드에서 확인하면 그 사진은 '확인 필요' 조건에서 빠진다. 다음 쪽을 건너뛰지 않게 offset을 줄인다.
  const cardOpts = { ...card };
  if (card && card.confirmable) {
    cardOpts.onConfirmed = (updated) => {
      if (query.status === 'needs_review') {
        offset = Math.max(0, offset - 1);
        if (total !== null) total = Math.max(0, total - 1);
        renderMore(null);
      }
      if (card.onConfirmed) card.onConfirmed(updated);
    };
  }

  function renderMore(lastCount) {
    const remaining = total === null ? null : Math.max(0, total - offset);
    let hasMore;
    if (remaining !== null) hasMore = remaining > 0;
    else if (lastCount !== null) hasMore = lastCount === PAGE_SIZE;
    else hasMore = !moreBtn.hidden;
    moreBtn.hidden = !hasMore;
    moreBtn.textContent = remaining ? `더 보기 (남은 ${remaining}장)` : '더 보기';
  }

  function append(items) {
    for (const asset of items) {
      if (groupBy) {
        const group = groupBy(asset);
        if (!listEl || group.key !== groupKey) {
          groupKey = group.key;
          listEl = h('ul', { class: 'asset-list' });
          body.append(h('section', { class: 'group' }, h('h2', { class: 'group-title' }, group.label), listEl));
        }
      } else if (!listEl) {
        listEl = h('ul', { class: 'asset-list' });
        body.append(listEl);
      }
      listEl.append(assetCard(asset, cardOpts));
    }
  }

  async function load() {
    if (busy) return;
    busy = true;
    retryBtn.hidden = true;
    moreBtn.disabled = true;
    status.textContent = '불러오는 중…';
    try {
      const res = await api.listAssets({ ...query, limit: PAGE_SIZE, offset });
      const items = Array.isArray(res.items) ? res.items : [];
      const first = offset === 0 && !listEl;
      total = typeof res.total === 'number' ? res.total : null;
      if (first && onFirst) onFirst(total, items);
      append(items);
      offset += items.length;
      status.textContent = '';
      if (first && items.length === 0) {
        body.replaceChildren(renderEmpty ? renderEmpty() : h('p', { class: 'empty' }, '사진이 없습니다.'));
      }
      if (items.length === 0) moreBtn.hidden = true;
      else renderMore(items.length);
    } catch (err) {
      status.textContent = err.message;
      retryBtn.hidden = false;
    } finally {
      busy = false;
      moreBtn.disabled = false;
    }
  }

  moreBtn.addEventListener('click', load);
  retryBtn.addEventListener('click', load);

  return { el, load };
}
