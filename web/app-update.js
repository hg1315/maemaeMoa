// 앱 업데이트 알림(계약 F18). 안드로이드 앱 0.11.0부터 WebView 사용자 에이전트에 붙는 `MaemaeMoaApp/<판>`이 있을 때만 쓴다.
// - 판은 major.minor.patch 세 자리 ASCII 숫자만 비교한다. 형식이 다르면 비교하지 않고 알리지 않는다.
// - 서버 조회(GET /api/app/android)는 앱 안에서만 한다. 실패·오프라인·옛 서버(경로 없음 404)·로그인 끊김이면 아무것도 보이지 않는다
//   (이 조회 때문에 로그인 화면으로 넘기지 않는다).
// - '나중에'는 그 판을 이 기기의 브라우저 저장소에 기억한다. 저장에 실패해도 지금 화면에서는 띠를 닫는다.
// - 받기는 같은 출처 /api/app/android/apk 링크다. 앱의 내려받기(세션 쿠키 포함)가 받는다. 파일 이름·판은 고르지 않는다.
// - `+` 메뉴의 '캡처 분류하기'(계약 F20 구현 확정 '웹 + 메뉴')도 같은 판 읽기·비교를 쓴다(맨 아래 절).

import { h } from './dom.js';
import { api } from './api.js';
import { icon } from './icons.js';

export const APK_URL = '/api/app/android/apk';
const LATER_KEY = 'moa-app-update-later';
const CACHE_MS = 5 * 60 * 1000;
const INSTALL_HINT = "내려받기가 끝나면 알림을 눌러 설치하세요. 처음 한 번은 '이 출처 허용'을 켜야 할 수 있습니다.";

/** 'x.y.z'(각 칸 ASCII 숫자 1~9자리) → [x, y, z]. 다른 형식(앞뒤 글자, 네 칸, 전각 숫자, 접미사 등)은 null. */
export function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const m = /^([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})$/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** a가 b보다 높으면 양수, 같으면 0, 낮으면 음수. 둘 다 parseVersion 결과여야 한다. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export function versionText(v) {
  return `${v[0]}.${v[1]}.${v[2]}`;
}

/** 사용자 에이전트의 앱 판. 토큰이 없거나 형식이 다르면 null(앱 밖 브라우저·예전 앱). */
export function appVersionFromUA(ua) {
  const m = /(?:^|\s)MaemaeMoaApp\/(\S+)(?=\s|$)/.exec(typeof ua === 'string' ? ua : '');
  return m ? parseVersion(m[1]) : null;
}

/** 이 화면이 앱(MaemaeMoaApp/ 토큰이 있는 WebView) 안인가. 판 형식이 깨져도 true. */
export function inApp() {
  try {
    return /(?:^|\s)MaemaeMoaApp\//.test(String((globalThis.navigator && globalThis.navigator.userAgent) || ''));
  } catch {
    return false;
  }
}

let appVersionCache;
/** 이 화면을 띄운 앱의 판([x, y, z]) 또는 null. */
export function appVersion() {
  if (appVersionCache === undefined) {
    let ua = '';
    try {
      ua = String((globalThis.navigator && globalThis.navigator.userAgent) || '');
    } catch {
      ua = '';
    }
    appVersionCache = appVersionFromUA(ua);
  }
  return appVersionCache;
}

/** 서버 응답 → 최신 판([x, y, z]) 또는 null. 계약 모양({available:true, latest:{version_name}})이 아니면 null. */
export function latestFromResponse(res) {
  if (!res || typeof res !== 'object' || res.available !== true) return null;
  const latest = res.latest;
  if (!latest || typeof latest !== 'object') return null;
  return parseVersion(latest.version_name);
}

let pending = null;
let pendingAt = 0;
/** 서버의 최신 판. 실패하면 null(던지지 않는다). 5분 동안은 같은 결과를 쓴다. */
function fetchLatest() {
  const now = Date.now();
  if (pending && now - pendingAt < CACHE_MS) return pending;
  pendingAt = now;
  pending = api.androidApp().then(latestFromResponse, () => null);
  return pending;
}

/** 서버 최신 APK 판([x, y, z]) 또는 null. 앱 밖·예전 앱·오프라인이면 서버에 묻지도 않는다. 실패도 null. */
function serverLatest() {
  if (!appVersion()) return Promise.resolve(null);
  if (globalThis.navigator && globalThis.navigator.onLine === false) return Promise.resolve(null);
  return fetchLatest();
}

/**
 * 알릴 새 판이 있는가. → {app, latest}([x, y, z] 둘) 또는 null.
 * 앱 밖·예전 앱·오프라인이면 서버에 묻지도 않는다.
 */
export async function checkUpdate() {
  const app = appVersion();
  const latest = await serverLatest();
  if (!app || !latest || compareVersions(latest, app) <= 0) return null;
  return { app, latest };
}

// ---------- '나중에' 기억 ----------

let laterMemory = null; // 저장소를 못 쓸 때 이 화면에서만 기억
function readLater() {
  let saved = null;
  try {
    saved = globalThis.localStorage.getItem(LATER_KEY);
  } catch {
    saved = null;
  }
  return parseVersion(saved) || parseVersion(laterMemory);
}

function saveLater(v) {
  laterMemory = versionText(v);
  try {
    globalThis.localStorage.setItem(LATER_KEY, laterMemory);
  } catch {
    // 저장소를 못 써도 이 화면에서는 닫힌다.
  }
}

/** 이 판을 '나중에'로 넘겼는가(같은 판만. 더 높은 판이 나오면 다시 알린다). */
export function isDismissed(latest) {
  const later = readLater();
  return Boolean(later && compareVersions(later, latest) === 0);
}

// ---------- 화면 ----------

export function downloadLink(label, hint) {
  return h(
    'a',
    {
      class: 'btn btn-small btn-primary',
      href: APK_URL,
      download: '',
      onclick: () => {
        hint.textContent = INSTALL_HINT;
      },
    },
    label,
  );
}

/**
 * 홈 위쪽 알림 띠. 처음에는 숨긴 빈 자리를 돌려주고, 알릴 새 판이 있을 때만 채워 보인다.
 * '나중에'를 누르면 그 판을 기억하고 띠를 닫는다.
 */
export function updateBand() {
  const band = h('div', { class: 'update-band', role: 'region', 'aria-label': '앱 업데이트', hidden: true });
  checkUpdate()
    .then((found) => {
      if (!found || isDismissed(found.latest)) return;
      const label = versionText(found.latest);
      const hint = h('p', { class: 'update-hint', role: 'status' });
      const later = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-small btn-quiet',
          onclick: () => {
            saveLater(found.latest);
            band.hidden = true;
            band.replaceChildren();
          },
        },
        '나중에',
      );
      band.replaceChildren(
        h('p', { class: 'update-text' }, `새 앱 ${label} 버전이 나왔습니다.`),
        h('div', { class: 'update-actions' }, downloadLink('받기', hint), later),
        hint,
      );
      band.hidden = false;
    })
    .catch(() => {});
  return band;
}

/**
 * 설정의 '앱 버전 <판>' 줄. 앱 밖 브라우저·예전 앱이면 null(줄 없음).
 * 새 판이 있으면 '최신 <판> · 받기'를 함께 보인다('나중에'와 상관없이 늘).
 */
export function appVersionBlock() {
  const app = appVersion();
  if (!app) return null;
  const latestRow = h('div', { class: 'app-version-latest', hidden: true });
  const block = h('div', { class: 'app-version' }, h('p', { class: 'app-version-line' }, `앱 버전 ${versionText(app)}`), latestRow);
  checkUpdate()
    .then((found) => {
      if (!found) return;
      const hint = h('p', { class: 'update-hint', role: 'status' });
      latestRow.replaceChildren(
        h('p', { class: 'app-version-line' }, `최신 ${versionText(found.latest)} ·`),
        downloadLink('받기', hint),
        hint,
      );
      latestRow.hidden = false;
    })
    .catch(() => {});
  return block;
}

// ---------- `+` 메뉴 '캡처 분류하기'(계약 F20 구현 확정 '웹 + 메뉴') ----------
// 분류 화면은 안드로이드 앱(네이티브)에 있고, 웹은 앱 전용 주소를 열기만 한다(본 화면 WebView만 가로챈다. 서버 경로 없음).

export const CLASSIFY_URL = 'maemaemoa://classify';
export const CLASSIFY_MIN = [0, 14, 0]; // 분류 화면이 들어간 APK 판
const TOKEN_MIN = [0, 11, 0]; // MaemaeMoaApp/ 토큰이 처음 붙은 APK 판

/**
 * 이 화면에서 '캡처 분류하기'를 어떻게 보일까. 'open'(0.14.0 이상) | 'update'(0.11.0 이상 0.14.0 미만) | null(항목 없음).
 * 토큰 없는 예전 앱·일반 브라우저·판 형식이 깨진 앱, 그리고 0.11.0보다 낮은 판 토큰은 null이다.
 */
export function classifyAccess(app = appVersion()) {
  if (!app) return null;
  if (compareVersions(app, CLASSIFY_MIN) >= 0) return 'open';
  if (compareVersions(app, TOKEN_MIN) >= 0) return 'update';
  return null;
}

/** 앱 전용 주소를 연다(앱의 본 화면 WebView가 가로채 분류 화면을 연다). */
export function openClassify() {
  globalThis.location.href = CLASSIFY_URL;
}

function menuParts(title, sub) {
  return [
    h('span', { class: 'choice-icon' }, icon('kind', { size: 22 })),
    h('span', { class: 'choice-title' }, title),
    h('span', { class: 'choice-sub' }, sub),
  ];
}

/**
 * `+` 메뉴 항목(캡처 올리기 바로 아래). 보일 것이 없으면 null.
 * - 'open': 누르면 onOpen()(메뉴를 닫고 openClassify를 부르는 쪽은 app.js).
 * - 'update': 누를 수 없는 같은 모양의 칸에 '새 앱(0.14.0 이상)이 필요합니다.'. F18 조회의 서버 최신 APK 판이
 *   0.14.0 이상일 때만 받기(같은 /api/app/android/apk)와, 누른 뒤 설치 안내를 보인다. 그보다 낮거나 없으면 안내만
 *   (받아도 분류하기를 쓸 수 없다). F18 띠의 '나중에'와 무관하게 이 받기는 남는다(계약 a22e41d).
 */
export function classifyMenuItem({ onOpen } = {}) {
  const access = classifyAccess();
  if (access === 'open') {
    return h(
      'button',
      { type: 'button', class: 'choice is-sub classify-choice', onclick: () => (onOpen ? onOpen() : openClassify()) },
      ...menuParts('캡처 분류하기', '폰의 스크린샷을 한 장씩 분류합니다.'),
    );
  }
  if (access !== 'update') return null;
  const hint = h('p', { class: 'update-hint', role: 'status' });
  const actions = h('span', { class: 'choice-actions', hidden: true });
  const item = h(
    'div',
    { class: 'choice is-sub is-static classify-choice' },
    ...menuParts('캡처 분류하기', `새 앱(${versionText(CLASSIFY_MIN)} 이상)이 필요합니다.`),
    actions,
  );
  serverLatest()
    .then((latest) => {
      if (!latest || compareVersions(latest, CLASSIFY_MIN) < 0) return;
      actions.replaceChildren(downloadLink('받기', hint), hint);
      actions.hidden = false;
    })
    .catch(() => {});
  return item;
}
