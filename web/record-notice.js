// 입력 위치 변경 안내(계약 F31): 입력 입구가 기록하기(+) 하나가 된 것을 로그인한 뒤 본 화면에서 한 번 알린다.
// 어떻게 닫든(확인·지금 기록하기·뒤로·바깥 누름) 이 기기에 본 것으로 기억한다. 저장하지 못하면 이번 화면 동안만 다시 띄우지 않는다.

import { h, uid } from './dom.js';
import { openModal, recordHint } from './components.js';

const SEEN_KEY = 'moa-record-notice-f31';
const OPEN_CLASS = 'record-notice-open';
let seenThisPage = false;

function seen() {
  if (seenThisPage) return true;
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function remember() {
  seenThisPage = true;
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    // 저장소를 못 쓰면 이번 화면 동안만 기억한다.
  }
}

/** 아직 보지 않았고 다른 창이 열려 있지 않으면 안내 시트를 띄운다. onRecord: '지금 기록하기'(기록하기 메뉴 열기). */
export function maybeShowRecordNotice({ onRecord } = {}) {
  if (seen() || document.querySelector('dialog[open]')) return;
  seenThisPage = true;
  const titleId = uid('dlg');
  const okBtn = h('button', { type: 'button', class: 'btn btn-block' }, '확인');
  const recordBtn = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, '지금 기록하기');
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet record-notice', 'aria-labelledby': titleId },
    h('h2', { class: 'dialog-title', id: titleId }, '입력은 이제 + 한 곳에서'),
    h(
      'p',
      null,
      '거래·배당금·캡처 입력 단추를 ',
      recordHint(' 하나로 모았습니다.', { narrow: '아래 가운데 + 기록하기', wide: '왼쪽 기록하기' }),
    ),
    h(
      'ul',
      { class: 'record-notice-list' },
      h('li', null, '+ > 거래 직접 입력'),
      h('li', null, '+ > 배당금·이자 입력'),
      h('li', null, '+ > 캡처 올리기'),
    ),
    h('p', { class: 'hint' }, '달력에서 날짜를, 종목 화면에서 종목을 고른 채로 누르면 그 값이 미리 채워집니다.'),
    h('div', { class: 'dialog-actions record-notice-actions' }, recordBtn, okBtn),
  );
  document.body.classList.add(OPEN_CLASS);
  const close = openModal(dialog, {
    onClose: () => {
      document.body.classList.remove(OPEN_CLASS);
      remember();
    },
  });
  okBtn.addEventListener('click', () => close());
  recordBtn.addEventListener('click', () => {
    close();
    if (onRecord) onRecord();
  });
  // 바깥(배경)을 누르면 닫는다. 시트 안의 여백을 누른 것과 구분하려고 위치로 본다.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) close();
  });
  okBtn.focus();
}
