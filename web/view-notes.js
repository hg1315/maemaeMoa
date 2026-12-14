// 매매 노트: 날짜·거래와 연결하지 않는 원칙·전략 메모장. 계약 0.27.0.
import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, focusSheetStart, openModal, toast, vibrate } from './components.js';
import { formatDateTime } from './dates.js';
import { groupDigits } from './format.js';
import { icon } from './icons.js';

export const NOTE_COLORS = [
  ['default', '기본'], ['red', '빨강'], ['orange', '주황'], ['yellow', '노랑'],
  ['green', '초록'], ['blue', '파랑'], ['purple', '보라'], ['pink', '분홍'],
];
const PAGE = 50;
const colorKey = (value) => NOTE_COLORS.some(([key]) => key === value) ? value : 'default';
const charCount = (value) => [...value].length;

export function noteCard(note, onOpen) {
  const titleId = uid('note-title'), excerptId = uid('note-excerpt'), dateId = uid('note-date');
  const pinId = note.pinned ? uid('note-pinned') : null;
  const excerpt = charCount(note.body) > 240 ? `${[...note.body].slice(0, 240).join('')}…` : note.body;
  return h('li', { class: 'notes-item' },
    h('button', {
      type: 'button', class: `note-card note-color-${colorKey(note.color)}`,
      'aria-labelledby': titleId, 'aria-describedby': [excerptId, dateId, pinId].filter(Boolean).join(' '),
      onclick: () => onOpen(note),
    },
    h('span', { class: 'note-card-head' },
      h('strong', { class: 'note-card-title', id: titleId }, note.title),
      note.pinned ? h('span', { class: 'note-card-pin', id: pinId }, icon('pin', { size: 16 }), '고정') : null,
    ),
    h('span', { class: 'note-card-body', id: excerptId }, excerpt || '본문 없이 제목만 적은 노트입니다.'),
    h('span', { class: 'note-card-date', id: dateId }, `수정 ${formatDateTime(note.updated_at)}`),
    ),
  );
}

/** 기록하기·목록의 편집이 같은 시트를 연다. 저장 실패·로그인 만료에도 초안을 유지한다. */
export function openNoteDialog({ note = null, onSaved, onDeleted } = {}) {
  const editing = Boolean(note?.id), titleId = uid('note-dialog');
  let color = colorKey(note?.color), pinned = Boolean(note?.pinned);
  let saving = false, asking = false;
  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, editing ? '매매 노트 수정' : '새 매매 노트');
  const titleIn = h('input', { type: 'text', class: 'input', value: note?.title || '', maxlength: 240,
    autocomplete: 'off', placeholder: '예: 매수 전 확인할 일', enterkeyhint: 'next' });
  const bodyIn = h('textarea', { class: 'input note-body-input', rows: 6, maxlength: 40000,
    value: note?.body || '', placeholder: '나의 매매 원칙과 배운 점을 자유롭게 적어 보세요.' });
  const count = h('p', { class: 'note-count hint', id: uid('note-count') });
  const fields = {};
  function field(key, label, input, extra = null) {
    input.id = uid(`note-${key}`);
    const msg = h('p', { class: 'field-msg is-error', id: uid('note-error'), role: 'alert' });
    fields[key] = { input, msg };
    input.setAttribute('aria-describedby', `${msg.id}${extra?.id ? ` ${extra.id}` : ''}`);
    return h('div', { class: 'field', 'data-field': key }, h('label', { class: 'field-label', for: input.id }, label), input, extra, msg);
  }
  function clearErrors() {
    for (const { input, msg } of Object.values(fields)) { input.removeAttribute('aria-invalid'); msg.textContent = ''; }
    formMsg.textContent = '';
  }
  function showError(key, text) {
    const target = fields[key];
    if (!target) { formMsg.textContent = text; return; }
    target.msg.textContent = text; target.input.setAttribute('aria-invalid', 'true'); target.input.focus();
  }
  function chooseColor(key) {
    if (saving || color === key) return;
    color = key; renderColor(); vibrate(12);
  }
  const colorButtons = NOTE_COLORS.map(([key, label], index) => h('button', {
    type: 'button', class: `note-color-choice note-color-${key}`, role: 'radio',
    'aria-label': `${label}색`, title: `${label}색`,
    onclick: () => chooseColor(key),
    onkeydown: (event) => {
      let next;
      if (['ArrowRight', 'ArrowDown'].includes(event.key)) next = (index + 1) % NOTE_COLORS.length;
      else if (['ArrowLeft', 'ArrowUp'].includes(event.key)) next = (index + NOTE_COLORS.length - 1) % NOTE_COLORS.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = NOTE_COLORS.length - 1;
      else return;
      event.preventDefault(); chooseColor(NOTE_COLORS[next][0]); colorButtons[next].focus();
    },
  }, h('span', { class: 'note-color-dot', 'aria-hidden': 'true' }, icon('check', { size: 18 }))));
  const colorLabel = h('p', { class: 'field-label', id: uid('note-colors') }, '노트 색상');
  const pinId = uid('note-pin');
  const pinButton = h('button', { type: 'button', class: 'note-pin-switch', role: 'switch', 'aria-labelledby': pinId,
    onclick: () => { if (saving) return; pinned = !pinned; pinButton.setAttribute('aria-checked', String(pinned)); vibrate(12); },
  }, h('span', { class: 'note-switch-knob', 'aria-hidden': 'true' }));
  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const deleteBtn = editing ? h('button', { type: 'button', class: 'btn btn-danger btn-block' }, '노트 삭제') : null;
  const fieldset = h('fieldset', { class: 'fieldset' },
    field('title', '제목', titleIn), field('body', '본문', bodyIn, count),
    h('div', { class: 'field' }, colorLabel, h('div', { class: 'note-colors', role: 'radiogroup', 'aria-labelledby': colorLabel.id }, colorButtons)),
    h('div', { class: 'note-pin-row' }, h('span', { id: pinId }, '상단에 고정'), pinButton),
  );
  const form = h('form', { class: 'form sheet-form', novalidate: true }, fieldset, formMsg, deleteBtn,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, saveBtn));
  const dialog = h('dialog', { class: 'dialog dialog-sheet note-dialog', 'aria-labelledby': titleId },
    h('div', { class: 'sheet-head' }, title, h('p', { class: 'hint' }, '날짜와 관계없이 나만의 원칙을 모아 두세요.')), form);
  function renderColor() {
    for (let i = 0; i < colorButtons.length; i += 1) {
      const selected = NOTE_COLORS[i][0] === color;
      colorButtons[i].setAttribute('aria-checked', String(selected));
      colorButtons[i].setAttribute('tabindex', selected ? '0' : '-1');
    }
  }
  function growBody() {
    count.textContent = `${groupDigits(charCount(bodyIn.value))} / 20,000자`;
    if (!bodyIn.isConnected) return;
    const scroll = dialog.scrollTop;
    const style = getComputedStyle(bodyIn), line = parseFloat(style.lineHeight) || 24;
    bodyIn.rows = 6;
    bodyIn.rows = Math.max(6, Math.min(30, Math.ceil((bodyIn.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / line)));
    dialog.scrollTop = scroll;
  }
  const snapshot = () => JSON.stringify([titleIn.value, bodyIn.value, color, pinned]);
  const initial = snapshot();
  const close = openModal(dialog, {
    keepOpen: () => {
      if (saving || asking) return true;
      if (snapshot() === initial) return false;
      setTimeout(requestClose, 0); return true;
    },
    onClose: () => window.removeEventListener('resize', growBody),
  });
  async function requestClose() {
    if (saving || asking) return;
    if (snapshot() !== initial) {
      asking = true;
      const ok = await confirmDialog({ title: '쓰던 노트를 닫을까요?', message: '저장하지 않은 내용은 사라집니다.', confirmLabel: '저장 안 하고 닫기' });
      asking = false; if (!ok) return;
    }
    close();
  }
  function setBusy(value, label = '저장하는 중…') {
    saving = value; fieldset.disabled = value; cancelBtn.disabled = value; saveBtn.disabled = value;
    if (deleteBtn) deleteBtn.disabled = value;
    saveBtn.textContent = value ? label : '저장';
  }
  cancelBtn.addEventListener('click', requestClose);
  dialog.addEventListener('cancel', (event) => { if (event.cancelable) { event.preventDefault(); requestClose(); } });
  titleIn.addEventListener('input', clearErrors);
  titleIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault(); bodyIn.focus();
  });
  bodyIn.addEventListener('input', () => { clearErrors(); growBody(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault(); if (saving || asking) return;
    clearErrors();
    const values = { title: titleIn.value.normalize('NFC').trim(), body: bodyIn.value.normalize('NFC').replace(/\r\n?/g, '\n'), color, pinned };
    let invalid = false;
    if (!values.title || charCount(values.title) > 120 || /[\x00-\x1f\x7f-\x9f]/.test(titleIn.value)) {
      showError('title', '제목은 줄바꿈·제어 문자 없이 1~120자로 입력해 주세요.'); invalid = true;
    } else if (charCount(values.body) > 20000 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(values.body)) {
      showError('body', '본문은 20,000자까지, 제어 문자는 줄바꿈·탭만 넣을 수 있습니다.'); invalid = true;
    }
    if (invalid) { vibrate([15, 60, 15]); return; }
    setBusy(true);
    try {
      const saved = editing ? await api.patchNote(note.id, values) : await api.createNote(values);
      close(); bumpData(); toast('매매 노트를 저장했습니다.', { tone: 'success' }); if (onSaved) onSaved(saved);
    } catch (err) {
      setBusy(false); showError(err.field, err.message); vibrate([15, 60, 15]);
    }
  });
  if (deleteBtn) deleteBtn.addEventListener('click', async () => {
    if (saving || asking) return;
    asking = true;
    const ok = await confirmDialog({ title: '이 노트를 삭제할까요?', message: '삭제하면 되돌릴 수 없습니다.', confirmLabel: '삭제', danger: true });
    asking = false; if (!ok || saving) return;
    setBusy(true, '삭제하는 중…');
    try {
      await api.deleteNote(note.id); close(); bumpData(); toast('매매 노트를 삭제했습니다.'); if (onDeleted) onDeleted(note);
    } catch (err) { setBusy(false); formMsg.textContent = err.message; vibrate([15, 60, 15]); }
  });
  renderColor(); pinButton.setAttribute('aria-checked', String(pinned)); growBody();
  window.addEventListener('resize', growBody); requestAnimationFrame(growBody);
  focusSheetStart(title, editing ? null : titleIn);
  return close;
}

export async function renderNotes(container, route, ctx) {
  let items = [], total = 0, generation = 0, timer = null, lastReset = true;
  const grid = h('ul', { class: 'notes-grid', 'aria-label': '매매 노트 목록' });
  const status = h('p', { class: 'list-status', role: 'status' });
  const retry = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => load(lastReset) }, '다시 불러오기');
  const more = h('button', { type: 'button', class: 'btn btn-block', hidden: true, onclick: () => load(false) }, '더 보기');
  const search = h('input', { type: 'search', class: 'input', maxlength: 200, 'aria-label': '매매 노트 검색',
    placeholder: '제목·본문 검색', autocomplete: 'off' });
  const empty = h('section', { class: 'card notes-empty', hidden: true }, icon('notebook', { size: 36 }),
    h('h2', { class: 'empty-title' }, '나만의 매매 원칙을 적어 보세요'),
    h('p', { class: 'hint' }, '손절 기준이나 매수 전 확인할 일을 정리해 보세요.'),
    h('p', { class: 'note-example' }, '예: 매수 전 확인할 일 · 오늘 배운 점'));
  const edit = (note = null) => openNoteDialog({ note, onSaved: () => load(true), onDeleted: () => load(true) });
  const root = h('section', { class: 'view notes-view' },
    h('header', { class: 'view-head is-sub' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
      h('h1', { class: 'view-title' }, '매매 노트'),
      h('button', { type: 'button', class: 'btn btn-primary notes-new', onclick: () => edit() }, icon('plus', { size: 18 }), '새 노트')),
    h('p', { class: 'hint notes-intro' }, '원칙을 적고, 나만의 방법을 다듬어 보세요.'),
    h('label', { class: 'search-box notes-search' }, icon('search', { size: 20 }), search),
    empty, grid, status, retry, more,
  );
  container.replaceChildren(root);
  async function load(reset = true) {
    const token = ++generation; lastReset = reset;
    retry.hidden = true; more.hidden = true; more.disabled = true; empty.hidden = true;
    status.textContent = '노트를 불러오는 중…'; grid.setAttribute('aria-busy', 'true');
    if (reset) { items = []; grid.replaceChildren(); }
    try {
      const result = await api.listNotes({ q: search.value.trim(), limit: PAGE, offset: reset ? 0 : items.length });
      if (token !== generation || !root.isConnected) return;
      items = reset ? result.items : [...items, ...result.items]; total = result.total;
      grid.replaceChildren(...items.map((note) => noteCard(note, edit)));
      status.textContent = total ? `노트 ${groupDigits(total)}개` : search.value.trim() ? '검색 결과가 없습니다.' : '';
      empty.hidden = total > 0 || Boolean(search.value.trim());
      more.hidden = items.length >= total;
    } catch (err) {
      if (token !== generation || !root.isConnected) return;
      status.textContent = err.message; retry.hidden = false;
    } finally {
      if (token === generation) { grid.removeAttribute('aria-busy'); more.disabled = false; }
    }
  }
  search.addEventListener('input', () => {
    generation += 1; clearTimeout(timer); more.hidden = true;
    timer = setTimeout(() => { if (root.isConnected) load(true); }, 220);
  });
  if (ctx.setRefresher) ctx.setRefresher(() => load(true));
  await load();
}
