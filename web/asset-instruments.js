// 사진을 보며 종목만 편집한다. 저장 전 초안은 이 시트 안에만 보관한다.
import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData, getRegisteredInstruments } from './state.js';
import { confirmDialog, focusSheetStart, listEditor, openModal, toast, vibrate } from './components.js';
import { assetName, foldName, normalizeName, originalUrl } from './format.js';

export function instrumentActionLabel(asset) {
  return Array.isArray(asset.instruments) && asset.instruments.length ? '종목 수정' : '종목 입력';
}

// 종목 시트와 정보 수정 시트는 하나만 연다(F29).
let activeAssetSheet = null;

export function assetSheetOpen() {
  return Boolean(activeAssetSheet);
}

/** 시트를 열었음을 알린다. 닫힐 때 부를 해제 함수를 돌려준다. */
export function holdAssetSheet() {
  const token = {};
  activeAssetSheet = token;
  return () => {
    if (activeAssetSheet === token) activeAssetSheet = null;
  };
}

/** 사진·확인 위치를 옮기지 않고 instruments만 PATCH한다. */
export function openInstrumentSheet({ asset, selectedName = '', onSaved, returnFocus } = {}) {
  if (assetSheetOpen()) return null;
  const release = holdAssetSheet();
  const titleId = uid('inst-title');
  const candidateId = uid('inst-candidates');
  const initial = Array.isArray(asset.instruments) ? [...asset.instruments] : [];
  const editor = listEditor({
    kind: 'text', label: '사진에 연결할 종목', values: initial,
    max: 30, maxLength: 60, placeholder: '사진에서 확인한 종목 이름',
    datalist: 'dl-instruments',
    emptyText: '연결된 종목이 없습니다.',
  });
  const input = editor.el.querySelector('input');
  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, instrumentActionLabel(asset));
  const previewMsg = h('p', { class: 'hint', role: 'status' });
  const preview = h('img', { class: 'instrument-preview', src: originalUrl(asset), alt: `${assetName(asset)} 원본 미리보기` });
  preview.addEventListener('error', () => {
    previewMsg.textContent = '사진을 불러오지 못했습니다. 종목은 직접 입력할 수 있습니다.';
  });
  const candidates = h('div', { class: 'instrument-candidates', 'aria-labelledby': candidateId });
  const candidateMsg = h('p', { class: 'hint', role: 'status' }, '기존 종목을 불러오는 중…');
  const retryCandidates = h('button', { type: 'button', class: 'btn', hidden: true }, '후보 다시 불러오기');
  const msg = h('p', { class: 'form-msg', role: 'status' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '저장');
  const fieldset = h('fieldset', { class: 'fieldset' },
    editor.el,
    h('section', { class: 'instrument-suggestions' },
      h('h3', { class: 'field-label', id: candidateId }, '종목 후보 · 인식 결과와 기존 종목'),
      candidates, candidateMsg, retryCandidates),
  );
  const form = h('form', null, fieldset, msg, h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, saveBtn));
  const dialog = h('dialog', { class: 'dialog dialog-sheet instrument-sheet', 'aria-labelledby': titleId },
    h('header', { class: 'sheet-head' }, title,
      h('p', { class: 'hint' }, '사진을 보며 종목을 추가하거나 빼세요. 저장하면 이 사진의 종목만 바뀝니다.'),
      selectedName ? h('p', { class: 'instrument-selected' }, '선택한 종목: ', h('strong', null, selectedName)) : null,
      h('p', { class: 'hint instrument-current' }, `현재 지정 종목: ${initial.length ? initial.join(', ') : '없음'}`)),
    h('div', { class: 'instrument-preview-frame' }, preview), previewMsg, form,
  );
  let saving = false;
  let asking = false;
  let finished = false;
  let saved = false;
  let loading = false;
  let registered = [];
  let failed = false;
  const suggested = asset.analysis && asset.analysis.suggested;
  const ocrNames = suggested && Array.isArray(suggested.instruments) ? suggested.instruments : [];
  const dirty = () => !saved && (editor.pending() || JSON.stringify(editor.values()) !== JSON.stringify(initial));
  const opener = document.activeElement;

  function say(message) {
    msg.textContent = message;
    msg.classList.toggle('is-error', Boolean(message));
  }

  function paintCandidates() {
    // 서버에 이미 등록된 표기를 먼저 사용한다. 공백·대소문자 차이는 같은 후보다.
    const names = new Map();
    for (const value of [...registered, ...ocrNames]) {
      if (typeof value !== 'string') continue;
      const name = normalizeName(value);
      if (!name || [...name].length > 60) continue;
      const key = foldName(name);
      if (!names.has(key)) names.set(key, name);
    }
    const ocrKeys = new Set(ocrNames.filter((n) => typeof n === 'string').map(foldName));
    const query = foldName(input.value);
    const selected = new Set(editor.values().map(foldName));
    const matches = [...names].filter(([key]) => !query || key.includes(query));
    matches.sort(([a], [b]) => Number(ocrKeys.has(b)) - Number(ocrKeys.has(a)));
    candidates.replaceChildren(...matches.slice(0, 30).map(([key, name]) => {
      const btn = h('button', { type: 'button', class: 'btn instrument-candidate', 'aria-pressed': String(selected.has(key)),
        'aria-label': `${name}${ocrKeys.has(key) ? ' · 인식 후보' : ''}${selected.has(key) ? ' · 추가됨' : ' 추가'}`,
      }, name, ocrKeys.has(key) ? h('span', { class: 'hint' }, '인식') : null);
      btn.addEventListener('click', () => {
        const values = editor.values();
        if (!selected.has(key) && values.length >= 30) {
          say('종목은 30개까지 넣을 수 있습니다.');
          return;
        }
        // 검색 중이던 접두어도 함께 저장되지 않게 후보 선택 시 입력 칸을 비운다.
        editor.set(selected.has(key) ? values : [...values, name]);
        say('');
        paintCandidates();
        // 후보를 고른 뒤에도 키보드로 바로 이어 입력할 수 있다.
        focusSheetStart(title, input);
      });
      return btn;
    }));
    candidateMsg.textContent = failed
      ? '기존 종목을 불러오지 못했습니다. 직접 입력하거나 후보를 다시 불러오세요.'
      : loading ? '기존 종목을 불러오는 중…'
        : matches.length > 30 ? '후보가 많습니다. 이름을 입력하면 좁혀 볼 수 있습니다.'
          : matches.length ? '후보를 누르면 편집 중인 목록에 추가됩니다.'
            : '맞는 후보가 없으면 종목 이름을 직접 입력하세요.';
    retryCandidates.hidden = !failed;
  }

  async function loadCandidates() {
    if (loading || saving) return;
    loading = true;
    failed = false;
    paintCandidates();
    try {
      const names = await getRegisteredInstruments();
      if (finished) return;
      registered = names;
    } catch {
      if (finished) return;
      failed = true;
    } finally {
      loading = false;
      if (!finished) paintCandidates();
    }
  }

  async function requestClose() {
    if (saving || asking) return;
    if (dirty()) {
      asking = true;
      const discard = await confirmDialog({ title: '입력한 내용을 버릴까요?',
        message: '저장하지 않은 종목 변경은 사라집니다.', confirmLabel: '버리기', cancelLabel: '계속 입력', danger: true });
      asking = false;
      if (!discard || finished) return;
    }
    close();
  }

  const close = openModal(dialog, {
    keepOpen: () => {
      if (saving) return true;
      if (!dirty()) return false;
      setTimeout(requestClose, 0);
      return true;
    },
    onClose: () => {
      finished = true;
      release();
      if (opener && opener.isConnected && opener.closest('dialog[open]')) opener.focus({ preventScroll: true });
      else if ((!opener || !opener.isConnected) && !document.querySelector('dialog[open]') && returnFocus) returnFocus();
    },
  });
  cancelBtn.addEventListener('click', requestClose);
  dialog.addEventListener('cancel', (event) => {
    if (!event.cancelable) return;
    event.preventDefault();
    requestClose();
  });
  retryCandidates.addEventListener('click', loadCandidates);
  input.addEventListener('input', paintCandidates);
  editor.el.addEventListener('click', paintCandidates);
  editor.el.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) paintCandidates();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || asking) return;
    if (editor.pending() && !editor.commitPending()) {
      input.focus();
      return;
    }
    if (JSON.stringify(editor.values()) === JSON.stringify(initial)) {
      saved = true;
      close();
      return;
    }
    saving = true;
    fieldset.disabled = true;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    saveBtn.textContent = '저장하는 중…';
    say('');
    let updated;
    try {
      updated = await api.patchAsset(asset.id, { instruments: editor.values() });
    } catch (err) {
      vibrate([15, 60, 15]);
      saving = false;
      fieldset.disabled = false;
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      saveBtn.textContent = '다시 저장';
      say(err.status === 401
        ? '로그인이 끊겼습니다. 입력은 유지됩니다. 다시 로그인한 뒤 ‘다시 저장’을 누르세요.'
        : `${err.message} 입력은 유지됩니다. ‘다시 저장’을 눌러 재시도하세요.`);
      return;
    }
    saved = true;
    saving = false;
    if (onSaved) onSaved(updated);
    close();
    bumpData();
    toast('사진의 종목을 저장했습니다.', { tone: 'success' });
  });
  loadCandidates();
  focusSheetStart(title, input);
  return close;
}
