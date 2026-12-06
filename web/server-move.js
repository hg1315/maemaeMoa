// 서버 옮기기와 새 소식(계약 F37).
// - 옛 서버(GET /api/server/move의 move_to가 있음): 로그인한 뒤 본 화면에서 '새 서버로 옮겨요' 시트(F31보다 먼저).
//   `변경 적용하기`는 앱 판 ≥ app_min이면 maemaemoa://move-server?to=<출처>, 판이 낮거나 깨졌으면 업데이트 안내 + F18 받기,
//   일반 브라우저면 새 출처를 같은 창에서 연다. `나중에`(뒤로·바깥 누름 포함)는 홈 위 띠를 남기고, 다음에 열면 다시 띄운다.
//   쓰기가 409 server_moved를 받아도 오류 알림 대신 같은 시트를 연다.
// - 새 서버(move_to 없음): 이 판을 처음 열 때 한 번 '새로워진 점' 시트. 본 판은 브라우저 저장소에 기억한다(F31과 같은 규칙).
// - 옛 서버(경로 없음)·오프라인·조회 실패면 아무것도 띄우지 않는다. 글은 모두 textContent로 넣는다.

import { h, uid } from './dom.js';
import { api, setServerMovedHandler } from './api.js';
import { openModal, setToastFilter } from './components.js';
import { appVersion, compareVersions, downloadLink, inApp, latestFromResponse, parseVersion, versionText } from './app-update.js';

export const NEWS_VERSION = '0.20.0';
export const NEWS = [
  "이자 기록: 기록하기(+) > 배당금 입력에서 '이자'를 고르면 CMA 이자를 적을 수 있어요",
  '배당·이자 화면에서 배당금과 이자를 나눠 보거나 함께 볼 수 있어요',
  "종목 화면에 그 종목의 배당금과 '실현손익 + 배당금'이 보여요",
  '제보 답변이 읽기 쉬워졌어요',
];
const NEWS_KEY = 'moa-news-seen';
const DEFAULT_APP_MIN = [0, 20, 0];
const MOVE_LINK = 'maemaemoa://move-server';

/** 'https://호스트[:포트]' 출처만(경로·쿼리·조각·사용자 정보 없음, 지금 출처와 다름). 아니면 null. */
export function moveOrigin(text) {
  if (typeof text !== 'string' || !text || /\s/.test(text)) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
  if (url.pathname !== '/' || url.search || url.hash || /[?#]/.test(text)) return null;
  if (globalThis.location && url.origin === globalThis.location.origin) return null;
  return url.origin;
}

/** 서버 응답 → {moveTo: 출처|null, appMin: [x, y, z]}. 계약 모양이 아니면 null. */
export function moveFromResponse(res) {
  if (!res || typeof res !== 'object' || !('move_to' in res)) return null;
  return { moveTo: moveOrigin(res.move_to), appMin: parseVersion(res.app_min) || DEFAULT_APP_MIN };
}

/** 이 화면에서 `변경 적용하기`를 어떻게 할까. 'app'(원클릭) | 'update'(앱 판이 낮거나 깨짐) | 'browser'. */
export function applyMode(appMin, app = appVersion(), appToken = inApp()) {
  if (!appToken) return 'browser';
  if (!app || compareVersions(app, appMin) < 0) return 'update';
  return 'app';
}

let movePending = null;
function loadMove() {
  if (!movePending) movePending = api.serverMove().then(moveFromResponse, () => null);
  return movePending;
}

let known = null; // 409에서 알게 된 새 출처(조회보다 앞설 수 있다)
let closeSheet = null; // 열린 시트를 닫는 함수
let movedDetail = null; // 409 본문의 문장. 시트가 열려 있으면 같은 문장의 알림은 띄우지 않는다.

function apply(info) {
  const mode = applyMode(info.appMin);
  if (mode === 'app') globalThis.location.href = `${MOVE_LINK}?to=${encodeURIComponent(info.moveTo)}`;
  else if (mode === 'browser') globalThis.location.assign(`${info.moveTo}/`);
}

function newsList() {
  return h('ul', { class: 'news-list' }, ...NEWS.map((line) => h('li', null, line)));
}

function sheet(cls, titleId, children, { onClose } = {}) {
  const dialog = h('dialog', { class: `dialog dialog-sheet news-sheet ${cls}`, 'aria-labelledby': titleId }, ...children);
  const close = openModal(dialog, { onClose });
  // 바깥(배경)을 누르면 닫는다. 시트 안의 여백을 누른 것과 구분하려고 위치로 본다.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) close();
  });
  return close;
}

/** 앱 판이 낮을 때 단추 자리: 업데이트 안내 + (서버 최신 APK가 app_min 이상이면) 받기. */
function updateBlock(appMin) {
  const hint = h('p', { class: 'update-hint', role: 'status' });
  const actions = h('div', { class: 'news-update-actions', hidden: true });
  api
    .androidApp()
    .then(latestFromResponse, () => null)
    .then((latest) => {
      if (!latest || compareVersions(latest, appMin) < 0) return;
      actions.replaceChildren(downloadLink('새 앱 받기', hint));
      actions.hidden = false;
    })
    .catch(() => {});
  return h(
    'div',
    { class: 'news-update' },
    h('p', { class: 'news-update-text' }, `먼저 새 앱(${versionText(appMin)})으로 업데이트해 주세요`),
    h('p', { class: 'hint' }, '설치한 뒤 앱을 다시 열면 여기에 변경 적용하기가 보여요.'),
    actions,
    hint,
  );
}

/** '매매모아가 새 서버로 옮겨요' 시트. 이미 열려 있으면 그대로 둔다. */
export function openMoveSheet(info, { onClose } = {}) {
  if (closeSheet) return;
  const titleId = uid('dlg');
  const mode = applyMode(info.appMin);
  const later = h('button', { type: 'button', class: 'btn btn-block' }, '나중에');
  const main =
    mode === 'update'
      ? updateBlock(info.appMin)
      : h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => apply(info) }, '변경 적용하기');
  const children = [
    h('h2', { class: 'dialog-title', id: titleId }, '매매모아가 새 서버로 옮겨요'),
    h(
      'p',
      null,
      '더 안정적으로 쓰도록 집의 NAS로 옮겼어요. 기록은 모두 그대로 옮겨 두었어요. 아래 단추를 한 번 누르면 바로 새 서버로 연결돼요.',
    ),
    mode === 'browser' ? h('p', { class: 'hint news-origin' }, `새 주소 ${info.moveTo} 에서 한 번 로그인해 주세요.`) : null,
    h('h3', { class: 'news-heading' }, '이번 판에서 바뀐 것'),
    newsList(),
    h('div', { class: 'dialog-actions news-actions' }, main, later),
  ];
  closeSheet = sheet('move-sheet', titleId, children, {
    onClose: () => {
      closeSheet = null;
      if (onClose) onClose();
    },
  });
  later.addEventListener('click', () => closeSheet && closeSheet());
  (mode === 'update' ? later : main).focus();
}

// ---------- 새로워진 점(새 서버, 판마다 한 번) ----------

let newsSeenThisPage = false;
function newsSeen() {
  if (newsSeenThisPage) return true;
  try {
    return globalThis.localStorage.getItem(NEWS_KEY) === NEWS_VERSION;
  } catch {
    return false;
  }
}

function rememberNews() {
  newsSeenThisPage = true;
  try {
    globalThis.localStorage.setItem(NEWS_KEY, NEWS_VERSION);
  } catch {
    // 저장소를 못 쓰면 이번 화면 동안만 기억한다.
  }
}

function openNewsSheet({ onClose } = {}) {
  newsSeenThisPage = true;
  const titleId = uid('dlg');
  const ok = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, '확인');
  const close = sheet(
    'whats-new',
    titleId,
    [
      h('h2', { class: 'dialog-title', id: titleId }, '새로워진 점'),
      h('p', { class: 'hint' }, `매매모아 ${NEWS_VERSION}에서 바뀐 것이에요.`),
      newsList(),
      h('div', { class: 'dialog-actions news-actions' }, ok),
    ],
    {
      onClose: () => {
        rememberNews();
        if (onClose) onClose();
      },
    },
  );
  ok.addEventListener('click', () => close());
  ok.focus();
}

// ---------- 본 화면에서 ----------

let decided = false;

/**
 * 로그인한 뒤 본 화면에서 부른다. 옮긴 서버면 이전 시트, 새 서버면 이 판의 '새로워진 점'(한 번)을 띄우고,
 * 닫히면(또는 띄울 것이 없으면) after()를 부른다(F31 안내). canShow()가 false거나 다른 창이 열려 있으면 다음으로 미룬다.
 */
export function maybeShowServerNotice({ canShow = () => true, after = () => {} } = {}) {
  if (decided) {
    after();
    return;
  }
  loadMove().then((info) => {
    if (decided) return;
    if (!canShow() || document.querySelector('dialog[open]')) return;
    decided = true;
    if (info && info.moveTo) {
      known = info;
      if (closeSheet) return;
      openMoveSheet(info, { onClose: after });
    } else if (info && !newsSeen()) {
      openNewsSheet({ onClose: after });
    } else {
      after();
    }
  });
}

/** 홈 위쪽 띠 '서버를 옮겼어요 · 변경 적용하기'. 옮긴 서버에서만 보이고 이 판에서는 숨길 수 없다. */
export function moveBand() {
  const band = h('div', { class: 'update-band move-band', role: 'region', 'aria-label': '서버 옮기기', hidden: true });
  loadMove()
    .then((info) => {
      const found = (info && info.moveTo && info) || known;
      if (!found) return;
      const go = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-small btn-primary',
          onclick: () => (applyMode(found.appMin) === 'update' ? openMoveSheet(found) : apply(found)),
        },
        '변경 적용하기',
      );
      band.replaceChildren(h('p', { class: 'update-text' }, '서버를 옮겼어요'), h('div', { class: 'update-actions' }, go));
      band.hidden = false;
    })
    .catch(() => {});
  return band;
}

/** 쓰기의 409 server_moved를 받으면 오류 알림 대신 이전 시트를 연다. 앱을 시작할 때 한 번 부른다. */
export function initServerMove() {
  setServerMovedHandler((moveTo, detail) => {
    const origin = moveOrigin(moveTo);
    if (!origin) return;
    movedDetail = detail;
    loadMove().then((info) => {
      known = { moveTo: origin, appMin: (info && info.appMin) || DEFAULT_APP_MIN };
      openMoveSheet(known);
    });
  });
  // 409 문장이 들어간 알림(앞에 덧붙인 문장 포함)은 시트가 대신한다.
  setToastFilter((message) => Boolean(movedDetail) && typeof message === 'string' && message.includes(movedDetail));
}
