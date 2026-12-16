// 여러 화면이 함께 쓰는 부품: 알림, 확인 창, 목록 편집기, 메타데이터 폼, 사진 카드, 페이지 목록.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData, getRegisteredInstruments } from './state.js';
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
let toastDone = null; // 지금 알림이 사라질 때 부를 함수(실행 취소 알림의 '그대로 두기')
let toastFilter = null;

/** fn(message)가 true면 그 알림을 띄우지 않는다(서버 옮기기 시트가 오류 알림을 대신할 때, 계약 F37). */
export function setToastFilter(fn) {
  toastFilter = fn;
}

/**
 * 잠깐 뜨는 알림(하단 탭 위, aria-live로 화면 낭독기가 읽는다).
 * action: {label, href} 링크 또는 {label, onClick} 단추. duration(ms)을 주지 않으면 4초(동작이 있으면 7초).
 * onExpire(): 시간이 다 되었거나 다른 알림이 덮었을 때(동작을 누르지 않았을 때) 부른다.
 */
export function toast(message, { action = null, duration = null, onExpire = null, tone = null } = {}) {
  const el = document.getElementById('toast');
  if (!el) return;
  if (toastFilter && toastFilter(message)) return;
  // 사용자 동작의 결과만 명시한다. 조회·자동 인식 등 일반 알림에는 진동하지 않는다.
  if (tone === 'success') vibrate(12);
  else if (tone === 'error') vibrate([15, 60, 15]);
  // 앞 알림이 실행 취소 알림이면 덮기 전에 그대로 진행시킨다.
  if (toastDone) {
    const fn = toastDone;
    toastDone = null;
    fn();
  }
  const hide = () => {
    el.hidden = true;
    el.replaceChildren();
    el.classList.remove('has-action');
  };
  let acted = false;
  if (action && action.label && (action.href || action.onClick)) {
    const ctl = action.href
      ? h('a', { class: 'toast-action', href: action.href }, action.label)
      : h('button', { type: 'button', class: 'toast-action' }, action.label);
    ctl.addEventListener('click', () => {
      acted = true;
      toastDone = null;
      if (action.onClick) action.onClick();
      setTimeout(hide, 0);
    });
    el.replaceChildren(h('span', { class: 'toast-text' }, message), ctl);
    el.classList.add('has-action');
  } else {
    el.replaceChildren();
    el.classList.remove('has-action');
    el.textContent = message;
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastDone = onExpire
    ? () => {
        if (!acted) onExpire();
      }
    : null;
  toastTimer = setTimeout(() => {
    const fn = toastDone;
    toastDone = null;
    hide();
    if (fn) fn();
  }, duration || (action ? 7000 : 4000));
}

// ---------- 모달 ----------

const openModals = new Set(); // close 함수
const modalDialogs = new Map(); // close 함수 → dialog
let suspended = []; // 로그인이 끊겨 잠시 내려 둔 창(연 순서)
const modalStack = []; // [{id, dialog, close, request}] 연 순서. 뒤로 가기는 맨 위부터 닫는다.
let modalSeq = 0;
let ignorePop = 0; // 창을 단추로 닫으며 되돌린 방문 기록(popstate)을 무시할 횟수
// 창을 단추로 닫으면 그 창이 쌓은 방문 기록을 되돌린다(history.back). 곧바로 다른 창이 열리면(선택 창 → 거래 시트)
// 되돌리지 않고 그 기록을 새 창이 물려받는다. back()은 늦게 실행되어 새 창의 기록을 지워 버리기 때문이다.
let pendingBack = null;
// history.back()은 늦게 끝난다. 그 사이에 주소를 바꾸면 되돌리기가 새 주소를 지워 버린다. 끝날 때까지 기다리게 한다.
let backInFlight = null;
let backSettle = null;

function settleBack() {
  if (backSettle) backSettle();
  backSettle = null;
  backInFlight = null;
}

/** 창을 닫으며 되돌린 방문 기록이 다 끝날 때까지 기다린다(그 뒤에 주소를 바꾸면 안전하다). */
export async function historySettled() {
  for (let i = 0; i < 50 && (pendingBack || backInFlight); i += 1) {
    if (backInFlight) await backInFlight;
    else await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 창을 닫은 직후 다른 화면으로 갈 때 쓴다: 방문 기록 정리가 끝난 뒤 주소를 바꾼다. */
export async function navigate(hash) {
  await historySettled();
  location.hash = hash;
}

/** 휴대폰처럼 화면 키보드가 뜨는 기기인가(그때는 시트를 열어도 입력 칸에 바로 초점을 주지 않는다). */
export function hasCoarsePointer() {
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

/** 시트를 열 때 초점: 마우스·키보드 기기는 첫 입력 칸, 휴대폰은 제목(자판이 갑자기 시트를 덮지 않게). */
export function focusSheetStart(title, firstInput) {
  if (firstInput && !hasCoarsePointer()) firstInput.focus();
  else if (title) title.focus();
}

/** 창에 '닫아 주세요'를 알린다: cancel을 보내고, 창이 막지 않으면(입력 확인이 없는 창) 바로 닫는다. */
function requestModalClose(entry, { animate = false } = {}) {
  const event = new Event('cancel', { cancelable: true });
  const go = entry.dialog.dispatchEvent(event);
  if (!go) return false; // 창이 스스로 판단한다(내용이 있으면 먼저 묻는다)
  if (animate && entry.dialog.classList.contains('dialog-sheet') && !reducedMotion()) {
    entry.dialog.style.setProperty('--drag-y', '110%');
    setTimeout(() => entry.close(), 180);
  } else {
    entry.close();
  }
  return true;
}

const HAPTICS_KEY = 'moa.haptics';
let hapticsFallback = null;

/** 기기별 설정. 저장하지 않았거나 저장소를 읽지 못하면 기본 켜짐이다. */
export function readHaptics() {
  if (hapticsFallback !== null) return hapticsFallback;
  try {
    return !['off', 'false', '0'].includes(localStorage.getItem(HAPTICS_KEY));
  } catch {
    return true;
  }
}

/** 저장 실패 시에도 이번 방문의 켜기·끄기는 적용한다. 반환값은 영구 저장 여부다. */
export function setHaptics(enabled) {
  hapticsFallback = Boolean(enabled);
  try {
    localStorage.setItem(HAPTICS_KEY, enabled ? 'on' : 'off');
    hapticsFallback = null;
    return true;
  } catch {
    return false;
  }
}

/** 웹 진동의 유일한 진입점. 사용자 조작 후의 비동기 저장 결과도 허용한다. */
export function vibrate(ms = 15) {
  try {
    if (!readHaptics() || typeof navigator.vibrate !== 'function') return;
    if (navigator.userActivation && !navigator.userActivation.isActive && !navigator.userActivation.hasBeenActive) return;
    navigator.vibrate(ms);
  } catch {
    // 진동이 없으면 넘어간다.
  }
}

let hapticsWired = false;

/** 공통 메뉴·기간 조작에 한 번만 연결한다. 이동·스크롤 이벤트는 구독하지 않는다. */
export function initHaptics() {
  if (hapticsWired) return;
  hapticsWired = true;
  // 달력 attachSwipe의 캡처 단계 클릭 차단 뒤에 실행한다. 메뉴 링크는 preventDefault로 직접 이동하므로 허용한다.
  document.addEventListener('click', (event) => {
    if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const control = event.target.closest?.('.tab, .tab-plus, .seg-btn, .period-step-btn, .month-choice, .zoom-cell, .cal-head .btn');
    if (!control || control.disabled || control.getAttribute('aria-disabled') === 'true') return;
    vibrate(12);
  });
}

export function reducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// 안드로이드 뒤로 가기·브라우저 뒤로 가기: 열린 창(시트·확대 화면)을 먼저 닫고 화면은 떠나지 않는다.
window.addEventListener('popstate', (event) => {
  if (ignorePop > 0) {
    ignorePop -= 1;
    settleBack();
    return;
  }
  const top = modalStack[modalStack.length - 1];
  if (!top) return;
  const state = event.state || {};
  if (state.modal === top.id) return;
  requestModalClose(top);
  // 창이 남았으면(내용이 있어 물어보는 중) 뒤로 가기 한 번을 다시 쌓아 둔다.
  setTimeout(() => {
    if (modalStack.includes(top) && !(history.state && history.state.modal === top.id)) {
      history.pushState({ ...(history.state || {}), modal: top.id }, '');
    }
  }, 0);
});

/** 손잡이를 잡고 아래로 끌어 닫는다. 반 넘게 내리거나 빠르게 튕기면 닫고, 아니면 돌아온다. */
function enableSheetDrag(dialog, entry) {
  const grip = h('div', { class: 'sheet-grip', 'aria-hidden': 'true' }, h('span', { class: 'sheet-grip-bar' }));
  dialog.prepend(grip);
  let pointer = null;
  let startY = 0;
  let startT = 0;
  let dy = 0;
  let lastY = 0;
  let lastT = 0;
  let speed = 0;
  const reset = () => {
    dialog.classList.remove('is-dragging');
    dialog.style.removeProperty('--drag-y');
    if (!dialog.getAttribute('style')) dialog.removeAttribute('style');
  };
  grip.addEventListener('pointerdown', (event) => {
    if (event.button > 0) return;
    pointer = event.pointerId;
    startY = lastY = event.clientY;
    startT = lastT = performance.now();
    dy = 0;
    speed = 0;
    grip.setPointerCapture(pointer);
    dialog.classList.add('is-dragging');
  });
  grip.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointer) return;
    const now = performance.now();
    dy = Math.max(0, event.clientY - startY);
    speed = (event.clientY - lastY) / Math.max(1, now - lastT);
    lastY = event.clientY;
    lastT = now;
    dialog.style.setProperty('--drag-y', `${Math.round(dy)}px`);
  });
  const end = (event) => {
    if (event.pointerId !== pointer) return;
    pointer = null;
    const height = dialog.getBoundingClientRect().height || 1;
    // 빠르게 튕김: 손을 뗄 때 아래로 0.8px/ms(초당 800px) 넘게 움직이고 있었다.
    const flick = speed > 0.8 && dy > 24;
    dialog.classList.remove('is-dragging');
    if (dy > height / 2 || flick) {
      const closed = requestModalClose(entry, { animate: true });
      if (!closed) reset(); // 창이 먼저 묻는 경우: 제자리로
    } else {
      reset(); // 반이 안 되면 돌아온다(transition)
    }
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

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
 * - 열면 방문 기록을 하나 쌓아, 뒤로 가기가 화면을 떠나지 않고 이 창을 닫게 한다.
 * - 시트(dialog-sheet)는 손잡이를 끌어 닫을 수 있다. 닫히면 연 단추로 초점을 돌려준다.
 */
export function openModal(dialog, { onClose, keepOpen } = {}) {
  let finished = false;
  let closing = false;
  const opener = document.activeElement;
  const entry = { id: (modalSeq += 1), dialog, close: null };
  const finish = () => {
    if (finished) return;
    finished = true;
    openModals.delete(close);
    modalDialogs.delete(close);
    const at = modalStack.indexOf(entry);
    if (at >= 0) modalStack.splice(at, 1);
    dialog.remove();
    if (openModals.size === 0) document.body.classList.remove('no-scroll');
    // 이 창이 쌓은 방문 기록이 맨 위에 있으면 조용히 되돌린다(곧바로 다른 창이 열리면 물려준다).
    if (history.state && history.state.modal === entry.id) {
      clearTimeout(pendingBack);
      pendingBack = setTimeout(() => {
        pendingBack = null;
        if (history.state && history.state.modal === entry.id) {
          ignorePop += 1;
          backInFlight = new Promise((resolve) => {
            backSettle = resolve;
          });
          // popstate가 오지 않는 경우(드묾)에도 영원히 기다리지 않게.
          setTimeout(settleBack, 1000);
          history.back();
        }
      }, 0);
    }
    if (opener && opener.isConnected && typeof opener.focus === 'function' && !document.querySelector('dialog[open]')) {
      try {
        opener.focus({ preventScroll: true });
      } catch {
        // 초점을 돌려줄 수 없으면 그대로 둔다.
      }
    }
    if (onClose) onClose();
  };
  function close() {
    if (finished) return;
    closing = true;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    finish();
  }
  entry.close = close;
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
  if (dialog.classList.contains('dialog-sheet')) enableSheetDrag(dialog, entry);
  document.body.append(dialog);
  document.body.classList.add('no-scroll');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  openModals.add(close);
  modalDialogs.set(close, dialog);
  modalStack.push(entry);
  const push = () => {
    if (modalStack.includes(entry) && !(history.state && history.state.modal === entry.id)) {
      history.pushState({ ...(history.state || {}), modal: entry.id }, '');
    }
  };
  if (pendingBack) {
    // 방금 닫힌 창의 기록을 물려받는다(되돌리기 취소).
    clearTimeout(pendingBack);
    pendingBack = null;
    history.replaceState({ ...(history.state || {}), modal: entry.id }, '');
  } else if (backInFlight) {
    backInFlight.then(push); // 되돌리기가 끝난 뒤에 쌓는다(먼저 쌓으면 되돌리기가 지운다)
  } else {
    push();
  }
  return close;
}

// 화면 키보드가 올라오면 시트를 그 위로 올리고, 입력 중인 칸이 가려지지 않게 한다(visualViewport).
if (window.visualViewport) {
  const vv = window.visualViewport;
  const sync = () => {
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    const root = document.documentElement;
    if (kb > 40) root.style.setProperty('--kb', `${kb}px`);
    else root.style.removeProperty('--kb');
    const focused = document.activeElement;
    if (kb > 40 && focused && focused.closest && focused.closest('dialog') && focused.matches('input, textarea, select')) {
      focused.scrollIntoView({ block: 'center' });
    }
  };
  vv.addEventListener('resize', sync);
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
      if (danger) vibrate(12);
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

/** 기존 종목을 명시적으로 펼친다. 선택은 해당 입력 초안만 바꾸며 저장하지 않는다. */
export function instrumentPickerButton({ input, onSelect } = {}) {
  const button = h('button', { type: 'button', class: 'btn instrument-picker-button',
    'aria-label': '기존 종목 선택', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, '기존 종목 선택 ▾');
  button.addEventListener('click', () => {
    const titleId = uid('instrument-picker');
    const title = h('h2', { id: titleId, class: 'dialog-title', tabindex: '-1' }, '기존 종목 선택');
    const search = h('input', { type: 'search', class: 'input', placeholder: '기존 종목 이름 검색', 'aria-label': '기존 종목 이름 검색' });
    const list = h('div', { class: 'instrument-picker-list', role: 'group', 'aria-label': '사진과 거래에 등록된 종목' });
    const status = h('p', { class: 'list-status', role: 'status' }, '기존 종목을 불러오는 중…');
    const retry = h('button', { type: 'button', class: 'btn', hidden: true }, '다시 조회');
    const cancel = h('button', { type: 'button', class: 'btn btn-block' }, '취소');
    const dialog = h('dialog', { class: 'dialog dialog-sheet', 'aria-labelledby': titleId },
      h('header', { class: 'sheet-head' }, title),
      h('p', { class: 'hint' }, '사진과 거래에 등록한 종목입니다. 새 이름은 원래 입력칸에 직접 적을 수 있습니다.'),
      search, list, status, retry, cancel);
    let finished = false;
    let loading = false;
    let selected = false;
    let names = [];
    const close = openModal(dialog, { onClose: () => {
      finished = true;
      button.setAttribute('aria-expanded', 'false');
      const target = selected ? input : button;
      if (target.isConnected) target.focus({ preventScroll: true });
    } });
    button.setAttribute('aria-expanded', 'true');
    function choose(name) {
      if (finished) return;
      if (onSelect) {
        const problem = onSelect(name);
        if (typeof problem === 'string' && problem) { status.textContent = problem; return; }
      } else {
        input.value = name;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      selected = true;
      close();
    }
    function paint() {
      const query = foldName(search.value);
      const found = names.filter((name) => foldName(name).includes(query));
      list.replaceChildren(...found.map((name) => h('button', {
        type: 'button', class: 'btn instrument-picker-option', onclick: () => choose(name),
      }, name)));
      status.textContent = found.length ? '' : names.length ? '일치하는 종목이 없습니다. 새 이름은 직접 입력하세요.' : '등록된 종목이 없습니다. 새 이름을 직접 입력할 수 있습니다.';
    }
    async function load() {
      if (loading || finished) return;
      loading = true;
      retry.hidden = true;
      status.textContent = '기존 종목을 불러오는 중…';
      try {
        names = await getRegisteredInstruments();
        if (!finished) paint();
      } catch (err) {
        if (finished) return;
        status.textContent = `기존 종목을 불러오지 못했습니다. ${err.message} 취소한 뒤 직접 입력하거나 다시 조회하세요.`;
        retry.hidden = false;
      } finally { loading = false; }
    }
    search.addEventListener('input', () => { if (!loading && retry.hidden) paint(); });
    search.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); const first = list.querySelector('button'); if (first) first.focus(); }
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault(); const first = list.querySelector('button'); if (first) first.click();
      }
    });
    list.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const options = [...list.querySelectorAll('button')];
      if (!options.length) return;
      event.preventDefault();
      const at = options.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
        : Math.max(0, Math.min(options.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)));
      options[next].focus();
    });
    retry.addEventListener('click', load);
    cancel.addEventListener('click', close);
    load();
    focusSheetStart(title, search);
  });
  return button;
}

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
  if (datalist === 'dl-instruments') {
    el.append(instrumentPickerButton({ input, onSelect: (name) => {
      const pending = input.value;
      input.value = name;
      if (!add()) { const problem = msg.textContent; input.value = pending; return problem; }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return null;
    } }));
  }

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
 * sheet: 정보 수정 시트용 촘촘한 배치(F29). 유형·매수/매도·상태를 한 줄에 두고 검색용 본문은 접는다.
 */
export function metaForm(asset, { compact = false, sheet = false, onSaved } = {}) {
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
  const noteIn = h('textarea', { class: 'input', rows: sheet ? 2 : 3, maxlength: 5000, value: base.note });
  const textIn = compact ? null : h('textarea', { class: 'input', rows: 5, maxlength: 20000, value: base.text });
  const textHint = h('p', { class: 'field-hint' });

  const msg = h('p', { class: 'form-msg', role: 'status' });
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, '저장');

  let textField = textIn ? field('검색용 본문', textIn, textHint, marks.text) : null;
  if (textField && sheet) {
    textField = h('details', { class: 'meta-text-details' },
      h('summary', { class: 'filters-summary' }, '검색용 본문'), textField);
  }
  const statusField = statusSel ? field('상태', statusSel) : null;

  const fields = h(
    'fieldset',
    { class: 'fieldset' },
    titleIn ? field('제목', titleIn) : null,
    dates.el,
    instruments.el,
    tags.el,
    h(
      'div',
      { class: sheet && statusField ? 'field-pair field-triple' : 'field-pair' },
      field('자료 유형', kindSel, null, marks.kind),
      field('매수/매도', sideSel, null, marks.side),
      sheet ? statusField : null,
    ),
    sheet ? null : statusField,
    field('메모', noteIn),
    textField,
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
      vibrate(12);
      if (onSaved) onSaved(updated);
    } catch (err) {
      vibrate([15, 60, 15]);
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
    isSaving: () => saving,
    /** 저장하지 않은 편집(입력 칸에 적어 두고 추가하지 않은 값 포함)이 있는가. */
    isDirty() {
      if (dates.pending() || instruments.pending() || tags.pending()) return true;
      const now = collect();
      return Object.entries(now).some(([key, value]) => !same(value, base[key]));
    },
  };
}

/**
 * 상태 표시(누를 수 없는 알림 배지) 공통 모양: 중립 회색. 강조색은 누르는 단추에만 쓴다(0.24.3, 앱 제보 63·64).
 * "자동 인식", "증권사 기준 맞춤 (날짜)", "인식 중…"이 이 한 통로를 쓴다.
 */
export function statusBadge(text, attrs = {}) {
  const extra = attrs.class ? ` ${attrs.class}` : '';
  return h('span', { ...attrs, class: `badge badge-status${extra}` }, text);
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
    badges.push(statusBadge('인식 중…'));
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

// ---------- 기록하기(+) 입구 (계약 F30) ----------
// 새 기록을 만드는 입구는 아래 탭(넓은 화면은 옆 메뉴)의 기록하기(+) 하나다. 빈 화면 안내의 단추도 같은 메뉴를 연다.

let recordOpener = null;

/** app.js가 기록하기(+) 메뉴를 여는 함수를 알려 준다. */
export function setRecordOpener(fn) {
  recordOpener = typeof fn === 'function' ? fn : null;
}

/** 기록하기(+) 메뉴를 연다(기본값은 열린 화면을 보고 메뉴가 정한다). */
export function openRecord() {
  if (recordOpener) recordOpener();
}

/** 빈 화면 안내의 큰 단추: 누르면 기록하기(+) 메뉴가 열린다. */
export function recordButton(className = 'btn btn-primary') {
  return h('button', { type: 'button', class: className, onclick: () => openRecord() }, '기록하기');
}

/** 입구를 알려 주는 안내 문구. 휴대폰은 '아래 + 기록하기', 넓은 화면(옆 메뉴)은 '왼쪽 기록하기'. */
export function recordHint(rest = '에서 캡처를 올리거나 직접 입력하세요.', { narrow = '아래 + 기록하기', wide = '왼쪽 기록하기' } = {}) {
  return h(
    'span',
    { class: 'record-hint' },
    h('span', { class: 'only-narrow' }, narrow),
    h('span', { class: 'only-wide' }, wide),
    rest,
  );
}

// ---------- 눌러서 고치기(앱 제보 59): 목록 카드·행을 통째로 누르는 하나의 통로 ----------

const OWN_CONTROLS = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"]';

/** target이 root 안의 다른 누름 요소(썸네일 링크 등) 안에 있으면 true. 그 누름은 그 요소 몫이다. */
export function inOwnControl(target, root) {
  for (let node = target; node && node !== root; node = node.parentElement) {
    if (typeof node.matches === 'function' && node.matches(OWN_CONTROLS)) return true;
  }
  return false;
}

/**
 * el(카드·행) 아무 데나 누르면 onPress(앱 제보 59). 컨테이너는 역할·이름·탭 멈춤 없이 클릭만 받아
 * 안의 내용·링크가 화면낭독기에 그대로 읽히고 li는 목록 항목으로 남는다. 키보드·낭독기 진입점은 기본 링크·단추.
 * 안의 링크·단추를 누른 것은 그 요소 동작만 하고, 글을 끌어 고른 뒤 뗀 것은 열지 않는다.
 */
export function makePressable(el, onPress) {
  el.classList.add('is-pressable');
  el.addEventListener('click', (event) => {
    if (inOwnControl(event.target, el)) return;
    const picked = typeof window.getSelection === 'function' ? String(window.getSelection() || '') : '';
    if (picked) return;
    onPress(event);
  });
  return el;
}

/** 기본 링크·단추가 있는 칸 전체 누름. el 자체가 기본 링크여도 쓰며 목록·본문 의미와 내부 조작은 유지한다. */
export function makeLinkPressable(el, link = el) {
  const plain = (event) => !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  const feedback = (event) => {
    if (event.isTrusted && plain(event) && (event.button === undefined || event.button === 0)) vibrate(12);
  };
  el.classList.add('is-link-pressable');
  link.classList.add('pressable-link');
  if (el === link) el.classList.add('is-pressable');
  else {
    makePressable(el, (event) => {
      if (!plain(event) || event.button !== 0) return;
      feedback(event);
      link.click();
    });
  }
  el.addEventListener('click', (event) => {
    if (inOwnControl(event.target, el) && !link.contains(event.target)) event.stopPropagation();
  });
  link.addEventListener('click', feedback);
  if (!link.matches('button')) link.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || !plain(event)) return;
    event.preventDefault();
    if (event.repeat) return;
    // 링크의 Space 기본 동작(페이지 스크롤)을 열기로 바꾼다. Enter는 기본 링크 동작을 쓴다.
    if (event.isTrusted) vibrate(12);
    link.click();
  });
  return el;
}

/** 카드 전체 누름의 키보드 진입점. 장식 화살표 없이 이름을 읽고, 초점 표시는 공통 카드 테두리로 보인다. */
export function pressAction(onPress, label) {
  return h('button', { type: 'button', class: 'row-primary-action visually-hidden', 'aria-label': label, onclick: () => onPress() });
}

// ---------- 가로 밀기로 이전·다음 기간(앱 제보 60) ----------

const SWIPE_EDGE = 24; // 화면 가장자리에서 시작한 밀기는 휴대폰의 뒤로 가기 몫이다
const SWIPE_LOCK = 10; // 이만큼 움직여야 가로·세로를 정한다
const SWIPE_RATIO = 1.5; // 가로가 세로의 1.5배를 넘어야 가로 밀기
const SWIPE_EASE = 'cubic-bezier(0.2, 0, 0, 1)';

/**
 * 손을 뗐을 때 갈 방향: -1 이전, 1 다음, 0 제자리. 왼쪽으로 밀면(dx < 0) 다음.
 * 판 너비의 18%(최소 48px)를 넘기거나, 24px 이상을 빠르게(0.5px/ms) 밀면 넘긴다. 못 가는 쪽이면 0.
 */
export function swipeOutcome(dx, ms, width, { canPrev = true, canNext = true } = {}) {
  const dist = Math.abs(dx);
  const far = dist >= Math.max(48, (width || 0) * 0.18);
  const fast = dist >= 24 && ms > 0 && dist / ms >= 0.5;
  if (!far && !fast) return 0;
  const dir = dx < 0 ? 1 : -1;
  return (dir < 0 ? canPrev : canNext) ? dir : 0;
}

/** 손가락을 따라갈 거리. 못 가는 쪽으로는 1/3만 따라가 끝이라는 느낌을 준다. */
export function swipeDrag(dx, { canPrev = true, canNext = true } = {}) {
  const allowed = dx < 0 ? canNext : canPrev;
  return allowed ? dx : dx / 3;
}

/**
 * el 위의 가로 밀기(터치·펜)로 이전·다음으로 간다. 세로 스크롤은 그대로(el에 touch-action: pan-y), 칸 누름도 그대로다.
 * resolve(): 지금 움직일 판 { target, canPrev, canNext, go(dir) } 또는 null(밀기 없음).
 * 손가락을 따라 target이 움직이고, 놓으면 넘기며 미끄러지거나 제자리로 돌아온다. 움직임 줄이기면 바로 넘긴다.
 */
export function attachSwipe(el, { resolve, canStart = () => true, outcome = swipeOutcome, axisRatio = SWIPE_RATIO, animateDrag = true }) {
  let s = null;
  let swipedAt = 0;
  let busy = false;

  const place = (target, x) => {
    target.style.setProperty('--swipe-x', `${x}px`);
    target.classList.add('is-swiping');
    if (target.parentElement) target.parentElement.classList.add('is-swipe-clip');
  };
  const unplace = (target) => {
    target.classList.remove('is-swiping');
    target.style.removeProperty('--swipe-x');
    if (target.parentElement) target.parentElement.classList.remove('is-swipe-clip');
  };
  const animate = (target, frames, opts) => {
    if (typeof target.animate !== 'function') return Promise.resolve(null);
    const anim = target.animate(frames, opts);
    return anim.finished.then(() => anim, () => anim);
  };

  async function settle(cur, x, dir) {
    const { target } = cur;
    if (!dir) {
      unplace(target);
      if (reducedMotion() || !x) return;
      busy = true;
      await animate(target, [{ transform: `translateX(${x}px)` }, { transform: 'none' }], { duration: 180, easing: SWIPE_EASE });
      busy = false;
      return;
    }
    if (!animateDrag || reducedMotion()) {
      unplace(target);
      cur.go(dir);
      return;
    }
    busy = true;
    const width = target.getBoundingClientRect().width || el.clientWidth || 300;
    if (target.parentElement) target.parentElement.classList.add('is-swipe-clip');
    const out = await animate(
      target,
      [{ transform: `translateX(${x}px)`, opacity: 1 }, { transform: `translateX(${-dir * width}px)`, opacity: 0 }],
      { duration: 160, easing: 'ease-in', fill: 'forwards' },
    );
    unplace(target);
    // 미끄러지는 동안 다른 화면으로 떠났거나 판이 바뀌었으면 떨어진 단추를 누르지 않는다(새 화면 주소를 달력으로 덮어쓰지 않게).
    const still = el.isConnected && target.isConnected ? resolve() : null;
    if (!still || still.target !== target) {
      if (out) out.cancel();
      if (target.parentElement) target.parentElement.classList.remove('is-swipe-clip');
      busy = false;
      return;
    }
    if (target.parentElement) target.parentElement.classList.add('is-swipe-clip');
    cur.go(dir);
    if (out) out.cancel();
    const next = resolve();
    const incoming = next && next.target ? next.target : target;
    if (incoming.parentElement) incoming.parentElement.classList.add('is-swipe-clip');
    await animate(
      incoming,
      [{ transform: `translateX(${dir * width * 0.35}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: 220, easing: SWIPE_EASE },
    );
    if (target.parentElement) target.parentElement.classList.remove('is-swipe-clip');
    if (incoming.parentElement) incoming.parentElement.classList.remove('is-swipe-clip');
    busy = false;
  }

  el.addEventListener('pointerdown', (event) => {
    swipedAt = 0;
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
    // 두 번째 손가락이면 지금 밀기를 버린다(확대·두 손가락 동작).
    if (!event.isPrimary) {
      if (s) {
        if (s.x && s.cur) unplace(s.cur.target);
        s = null;
      }
      return;
    }
    const nearEdge = event.clientX < SWIPE_EDGE || event.clientX > window.innerWidth - SWIPE_EDGE;
    const cur = busy || nearEdge || !canStart(event) ? null : resolve();
    s = cur && cur.target ? { id: event.pointerId, x0: event.clientX, y0: event.clientY, t0: event.timeStamp, cur, horizontal: false, x: 0 } : null;
  });
  el.addEventListener('pointermove', (event) => {
    if (!s || s.id !== event.pointerId) return;
    const dx = event.clientX - s.x0;
    const dy = event.clientY - s.y0;
    if (!s.horizontal) {
      if (Math.abs(dx) < SWIPE_LOCK && Math.abs(dy) < SWIPE_LOCK) return;
      if (Math.abs(dx) < Math.abs(dy) * axisRatio) {
        s = null; // 세로 스크롤
        return;
      }
      s.horizontal = true;
    }
    if (!animateDrag || reducedMotion()) return;
    s.x = swipeDrag(dx, s.cur);
    place(s.cur.target, s.x);
  });
  el.addEventListener('pointerup', (event) => {
    if (!s || s.id !== event.pointerId) return;
    const cur = s;
    s = null;
    if (!cur.horizontal) return;
    swipedAt = Date.now();
    const width = cur.cur.target.getBoundingClientRect().width || el.clientWidth;
    const dir = outcome(event.clientX - cur.x0, event.timeStamp - cur.t0, width, { ...cur.cur, dy: event.clientY - cur.y0 });
    settle(cur.cur, cur.x, dir);
  });
  el.addEventListener('pointercancel', (event) => {
    if (!s || s.id !== event.pointerId) return;
    const cur = s;
    s = null;
    if (cur.horizontal) settle(cur.cur, cur.x, 0);
  });
  // 가로로 정한 밀기는 브라우저의 관성 스크롤이 시작되지 않게 막는다(빠른 밀기 뒤 첫 탭이 사라지지 않게, F15).
  el.addEventListener(
    'touchmove',
    (event) => {
      if (s && s.horizontal && event.touches.length === 1 && event.cancelable) event.preventDefault();
    },
    { passive: false },
  );
  // 민 손가락을 뗄 때 생기는 click은 칸 누름이 아니다.
  el.addEventListener(
    'click',
    (event) => {
      // go()가 ‹ › 단추를 누르는 프로그램 click(isTrusted=false)은 막지 않는다.
      if (!event.isTrusted || !swipedAt || Date.now() - swipedAt > 600) return;
      swipedAt = 0;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

/** 분할 화면: 60px 이상, 가로가 세로의 2배 이상인 밀기만 이웃 보기로 전환한다. */
export function segmentSwipeOutcome(dx, dy, { canPrev = true, canNext = true } = {}) {
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 2) return 0;
  return dx < 0 ? (canNext ? 1 : 0) : (canPrev ? -1 : 0);
}

/** 입력·시트·표·차트·칩·가로 스크롤 영역은 원래 조작을 우선한다. */
export function segmentSwipeStart(el, target) {
  if (!target || !el.contains(target) || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return false;
  if (target.closest('input, textarea, select, button, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"], table, svg, canvas, .table-box, .chart, .segmented, .pill-row, .chip-row, .chips, [data-no-swipe]')) return false;
  for (let node = target; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (['auto', 'scroll'].includes(style.overflowX)) return false;
    if (node === el) break;
  }
  return true;
}

/** 순서 있는 분할 화면의 공통 진입점. 클릭과 같은 onChange를 쓰고 표시·기억·효과는 기존 화면 전환에 맡긴다. */
export function attachSegmentSwipe(el, { keys, getValue, onChange }) {
  attachSwipe(el, {
    canStart: (event) => segmentSwipeStart(el, event.target),
    axisRatio: 2,
    animateDrag: false,
    outcome: (dx, _ms, _width, current) => segmentSwipeOutcome(dx, current.dy, current),
    resolve: () => {
      const index = keys.indexOf(getValue());
      if (index < 0) return null;
      return { target: el, canPrev: index > 0, canNext: index < keys.length - 1,
        go: (dir) => onChange(keys[index + dir]) };
    },
  });
}

const SWIPE_HINT_KEY = 'moa-swipe-hint';
let swipeHintShown = false;

/** 처음 한 번만 짧은 알림(토스트)으로 밀어서 넘길 수 있다고 알린다. 손가락 기기에서만, 본 것은 이 기기에 기억한다. */
export function swipeHint(message = '옆으로 밀어서 넘길 수 있어요') {
  if (swipeHintShown || !hasCoarsePointer()) return;
  swipeHintShown = true;
  try {
    if (localStorage.getItem(SWIPE_HINT_KEY) === '1') return;
    localStorage.setItem(SWIPE_HINT_KEY, '1');
  } catch {
    // 저장소를 못 쓰면 이번 화면 동안만 기억한다.
  }
  toast(message);
}
