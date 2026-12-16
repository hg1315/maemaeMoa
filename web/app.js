// 매매모아 화면 진입점: 로그인 분기, 주소(#) 라우팅, 탭·사이드바, 로그아웃.

import { api, setUnauthorizedHandler } from './api.js';
import { h, uid } from './dom.js';
import {
  session,
  bumpData,
  dataVersion,
  onDataChange,
  resetData,
  getDashboard,
  getInstruments,
  getTags,
  getTradeTags,
} from './state.js';
import {
  closeModals,
  confirmDialog,
  hasCoarsePointer,
  hasSuspendedModals,
  historySettled,
  initHaptics,
  openModal,
  reducedMotion,
  resumeModals,
  setRecordOpener,
  suspendModals,
  toast,
} from './components.js';
import { initPwa } from './pwa.js';
import { renderSettings } from './view-settings.js';
import { foldName } from './format.js';
import { isValidYmd } from './dates.js';
import { openTradeDialog } from './trades.js';
import { HOME_VIEW_KEYS, renderDashboard } from './view-dashboard.js';
import { renderTrades } from './view-trades.js';
import { renderDates } from './view-dates.js';
import { renderInstruments } from './view-instruments.js';
import { renderCaptures, collectionHash, clearRecentCaptureSearches } from './view-captures.js';
import { clearCalendarMemory } from './calendar-zoom.js';
import { renderAsset } from './view-asset.js';
import { icon } from './icons.js';
import { getVersion, loadQuestionIssues, onQuestionIssues, openIssueSheet, renderIssues } from './issues.js';
import { renderReview } from './view-review.js';
import { renderDividends } from './view-dividends.js';
import { renderHelp, renderHelpPage } from './view-help.js';
import { openDividendDialog } from './dividends.js';
import { openJournalDialog } from './journal.js';
import { renderJournal } from './view-journal.js';
import { openMonthlyDialog, renderMonthly } from './view-monthly.js';
import { openNoteDialog, renderNotes } from './view-notes.js';
import {
  addUploadFiles,
  clearUploads,
  initUpload,
  onUploadChange,
  resumeUploads,
  showUploadScreen,
  uploadCounts,
} from './upload.js';
import { appVersion, inApp, parseVersion, versionText } from './app-update.js';
import { maybeShowRecordNotice } from './record-notice.js';
import { initServerMove, maybeShowServerNotice } from './server-move.js';

const $ = (id) => document.getElementById(id);

const els = {
  boot: $('boot'),
  bootMsg: $('boot-msg'),
  bootRetry: $('boot-retry'),
  auth: $('auth'),
  guide: $('guide'),
  authLead: $('auth-lead'),
  loginForm: $('login-form'),
  setupForm: $('setup-form'),
  app: $('app'),
  view: $('view'),
  detail: $('detail'),
  upload: $('upload'),
  settingsLink: $('settings-link'),
  recordLink: $('record-link'),
  reportBtn: $('report-btn'),
  sideReport: $('side-report'),
  reportBadge: $('report-badge'),
  sideReportBadge: $('side-report-badge'),
  uploadBadge: $('upload-badge'),
  tabs: Array.from(document.querySelectorAll('.tab')),
};

const VIEWS = {
  home: renderDashboard,
  calendar: renderDates,
  captures: renderCaptures,
  instruments: renderInstruments,
  trades: renderTrades,
  settings: renderSettings,
  issues: renderIssues,
  review: renderReview,
  dividends: renderDividends,
  journal: renderJournal,
  monthly: renderMonthly,
  notes: renderNotes,
  help: renderHelp,
};
const TAB_NAMES = ['home', 'calendar', 'notes', 'instruments'];
// 탭이 아닌 화면이 강조할 탭. 거래 내역·배당금·시장 일지·캡처(0.23.6, 앱 제보 51: 하단 탭에서 뺐다)는 홈에서 들어오는 화면이다. 없으면 강조하지 않는다.
const TAB_OF = { captures: 'home', trades: 'home', dividends: 'home', journal: 'home', monthly: 'home', settings: null, issues: null, review: null, help: null };

/**
 * 뒤로 단추가 있는 하위 화면인지. 하위 화면에서는 상단 바(로고·제보·설정)를 숨기고 화면 머리가 대신한다.
 * 탭 화면(홈·달력·종목 목록)과 올리기 화면은 상단 바를 보인다. 캡처 화면은 홈의 하위 화면이다(0.23.6).
 */
function isSubScreen(r, where) {
  if (where === 'detail') return true;
  if (where === 'upload') return false;
  if (['trades', 'settings', 'issues', 'review', 'dividends', 'journal', 'monthly', 'help'].includes(r.name)) return true;
  if (r.name === 'instruments' && r.args.length) return true;
  if (r.name === 'captures') return true;
  return false;
}

function markScreen(r, where) {
  document.body.classList.toggle('is-sub-screen', isSubScreen(r, where));
  // 확인 화면은 한 가지 일에 집중한다: 하단 탭 대신 확인 단추 막대.
  document.body.classList.toggle('is-focus', where === 'main' && r.name === 'review');
}

/**
 * 예전 주소 → 새 주소(F6 화면 구조 개편). 쿼리는 그대로 넘긴다.
 * #/dashboard → #/home, #/dates → #/calendar, #/search → #/captures, #/inbox/… → 정리할 것 모음.
 */
function legacyHash(r) {
  const qs = r.params.toString();
  const withQuery = (path) => (qs ? `${path}?${qs}` : path);
  switch (r.name) {
    case 'dashboard':
      return withQuery('#/home');
    case 'dates':
      return withQuery('#/calendar');
    case 'search':
      return withQuery('#/captures');
    case 'inbox':
      return collectionHash(r.args[0] === 'review' ? 'state:needs_review' : 'state:undated');
    default:
      return null;
  }
}

let active = false; // 앱 화면이 보이는 중(로그인됨)
let expired = false; // 쓰던 중에 로그인이 끊김
let shown = null; // 'main' | 'detail' | 'upload'
let activeTab = 'home';
let historyIndex = 0;
let detailToken = 0;
const main = { key: null, version: -1, scrollY: 0 };
const detail = { id: null, ok: false };
const uploadView = { scrollY: 0 };
const lastTabHash = {};

// ---------- 주소 ----------

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/home';
  const cut = raw.indexOf('?');
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const query = cut < 0 ? '' : raw.slice(cut + 1);
  const segments = path.split('/').filter(Boolean).map(safeDecode);
  return {
    key: raw,
    name: segments[0] || 'home',
    args: segments.slice(1),
    params: new URLSearchParams(query),
  };
}

// 앱 안에서 몇 번째 화면인지 기록해 두고, 0보다 클 때만 '뒤로'가 앱 안에 머문다.
function syncHistoryIndex() {
  const state = history.state;
  if (state && typeof state.idx === 'number') {
    historyIndex = state.idx;
  } else {
    historyIndex += 1;
    history.replaceState({ idx: historyIndex }, '');
  }
}

function rememberTab(name) {
  if (TAB_NAMES.includes(name)) lastTabHash[name] = location.hash || `#/${name}`;
}

const ctx = {
  /** 주소만 바꾼다(다시 그리지 않음). 날짜별 화면이 고른 날짜를 주소에 남길 때 쓴다. */
  replaceRoute(hash) {
    history.replaceState(history.state, '', hash);
    const route = parseHash();
    main.key = route.key;
    rememberTab(route.name);
  },
  /** 그 주소로 간다. 이미 같은 주소면 화면을 새로 그린다. */
  async go(hash) {
    // 방금 닫은 창의 방문 기록 정리가 끝난 뒤에 주소를 바꾼다(늦게 끝나는 history.back이 새 주소를 지우지 않게).
    await historySettled();
    const before = location.href;
    location.hash = hash;
    if (location.href === before) route({ force: true });
  },
  back(fallback = '#/home') {
    if (historyIndex > 0) history.back();
    else replaceAndRoute(fallback);
  },
  reload() {
    route({ force: true });
  },
  /** 기록하기(+) 메뉴를 연다(계약 F30: 새 기록의 입구는 하나). */
  openRecord() {
    openRecordChooser();
  },
  /** 목록 화면이 '그 자리에서 다시 읽기'를 알려 준다(상세에서 돌아왔을 때 스크롤 위치를 지키려고). */
  setRefresher(fn) {
    main.refresher = typeof fn === 'function' ? fn : null;
  },
  logout() {
    logout();
  },
};

/** 방문 기록을 늘리지 않고 주소를 바꾼 뒤 그 화면을 그린다. */
function replaceAndRoute(hash) {
  history.replaceState({ idx: historyIndex }, '', hash);
  route();
}

function show(name) {
  if (shown === 'main') main.scrollY = window.scrollY;
  if (shown === 'upload') uploadView.scrollY = window.scrollY;
  shown = name;
  els.view.hidden = name !== 'main';
  els.detail.hidden = name !== 'detail';
  els.upload.hidden = name !== 'upload';
}

function updateNav(routeName) {
  let current = activeTab; // 사진 상세는 들어온 탭을 그대로 강조한다.
  if (shown === 'upload') current = null;
  else if (TAB_NAMES.includes(routeName)) current = routeName;
  else if (routeName in TAB_OF) current = TAB_OF[routeName];
  for (const tab of els.tabs) {
    if (tab.dataset.tab === current) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  const mark = (el, on) => (on ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current'));
  mark(els.recordLink, shown === 'upload');
  mark(els.settingsLink, routeName === 'settings' || routeName === 'issues' || routeName === 'help');
}

/** 제보에 넣는 오류 설명. 서버 오류는 상태 번호만, 화면 코드 오류는 종류와 문장만(화면 내용·금액·종목은 넣지 않는다). */
function errorNote(err) {
  if (!err) return '';
  if (typeof err.status === 'number') return `서버 응답 오류 ${err.status}`;
  const name = typeof err.name === 'string' ? err.name : 'Error';
  const message = typeof err.message === 'string' ? err.message.slice(0, 200) : '';
  return message ? `화면 오류 ${name}: ${message}` : `화면 오류 ${name}`;
}

function showViewError(container, err) {
  console.error(err);
  const note = errorNote(err);
  container.replaceChildren(
    h(
      'section',
      { class: 'view' },
      h(
        'div',
        { class: 'empty' },
        h('span', { class: 'empty-icon' }, icon('report')),
        h('p', { class: 'empty-title', role: 'alert' }, '문제가 생겼습니다'),
        h('p', null, '화면을 표시하지 못했습니다. 다시 시도해도 같으면 알려 주세요.'),
        h(
          'div',
          { class: 'empty-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-primary',
              onclick: () =>
                openIssueSheet({
                  kind: 'bug',
                  title: '화면이 표시되지 않아요',
                  body: `무엇을 했나요?\n\n(자동으로 붙인 오류 정보: ${note || '없음'})`,
                }),
            },
            '이 문제 제보하기',
          ),
        ),
      ),
    ),
  );
}

// ---------- 화면 전환(View Transitions) ----------
// 탭 사이는 짧은 교차, 목록 → 상세는 옆에서 밀려 들어오고 뒤로 가면 반대로. API가 없거나 움직임 줄이기면 바로 바꾼다.

let lastNav = null; // {key, name, root}

function isRootTab(r) {
  return TAB_NAMES.includes(r.name) && !r.args.length;
}

/** 이번 이동의 전환 종류: 'tab' | 'forward' | 'back' | null(전환 없음). */
function navKind(r, dir) {
  if (!dir || !lastNav || lastNav.key === r.key) return null;
  if (lastNav.name === 'home' && r.name === 'home') {
    const viewOf = (key) => new URLSearchParams(key.split('?')[1] || '').get('view') || 'summary';
    const from = HOME_VIEW_KEYS.indexOf(viewOf(lastNav.key)), to = HOME_VIEW_KEYS.indexOf(viewOf(r.key));
    if (from >= 0 && to >= 0 && from !== to) return to > from ? 'forward' : 'back';
  }
  if (lastNav.root && isRootTab(r)) return 'tab';
  return dir;
}

function withTransition(kind, update) {
  if (!kind || typeof document.startViewTransition !== 'function' || reducedMotion() || document.hidden) return update();
  return new Promise((resolve, reject) => {
    const root = document.documentElement;
    root.dataset.nav = kind;
    let vt;
    try {
      vt = document.startViewTransition(() => {
        const p = Promise.resolve().then(update);
        p.then(resolve, reject);
        // 내용이 다 올 때까지 화면을 멈춰 두지 않는다: 새 화면의 첫 모습(뼈대)이 그려지는 순간만 기다린다.
        return Promise.race([p.catch(() => {}), new Promise((done) => setTimeout(done, 80))]);
      });
    } catch {
      delete root.dataset.nav;
      Promise.resolve().then(update).then(resolve, reject);
      return;
    }
    // 새 전환이 앞 전환을 건너뛰게 하면 ready·updateCallbackDone이 거부된다(정상). 처리하지 않은 거부로 남기지 않는다.
    vt.ready.catch(() => {});
    vt.updateCallbackDone.catch(() => {});
    vt.finished
      .catch(() => {})
      .finally(() => {
        if (root.dataset.nav === kind) delete root.dataset.nav;
      });
  });
}

/**
 * 지금 주소에 맞는 화면을 보여 준다.
 * force: 같은 주소여도 새로 그린다. keepDetail: 이미 열린 상세는 그대로 둔다(다시 로그인한 직후).
 * nav: 'forward' | 'back'(주소가 바뀌어 온 경우) — 화면 전환 방향.
 */
async function route({ force = false, keepDetail = false, keepModals = false, nav = null } = {}) {
  if (!active) return;
  const r = parseHash();
  const kind = force ? null : navKind(r, nav);
  lastNav = { key: r.key, name: r.name, root: isRootTab(r) };
  return withTransition(kind, () => routeNow({ force, keepDetail, keepModals }));
}

async function routeNow({ force = false, keepDetail = false, keepModals = false } = {}) {
  if (!active) return;
  if (!keepModals) closeModals();
  const r = parseHash();
  // 화면을 옮기면 여러 장 선택 상태는 끝난다(캡처 화면이 다시 켠다).
  document.body.classList.remove('is-selecting');

  const moved = legacyHash(r);
  if (moved) {
    replaceAndRoute(moved);
    return;
  }

  if (r.name === 'asset' && r.args[0]) {
    const id = r.args[0];
    show('detail');
    markScreen(r, 'detail');
    updateNav(r.name);
    if (keepDetail && !force && detail.id === id && detail.ok) return;
    detailToken += 1;
    const token = detailToken;
    detail.id = id;
    detail.ok = false;
    window.scrollTo(0, 0);
    let ok = false;
    try {
      ok = await renderAsset(els.detail, id, ctx);
    } catch (err) {
      showViewError(els.detail, err);
    }
    if (token === detailToken) detail.ok = ok;
    return;
  }

  if (r.name === 'upload') {
    show('upload');
    markScreen(r, 'upload');
    updateNav(r.name);
    window.scrollTo(0, uploadView.scrollY);
    showUploadScreen();
    return;
  }

  const render = VIEWS[r.name];
  if (!render) {
    replaceAndRoute('#/home');
    return;
  }

  show('main');
  markScreen(r, 'main');
  if (TAB_NAMES.includes(r.name)) activeTab = r.name;
  else if (TAB_OF[r.name]) activeTab = TAB_OF[r.name];
  rememberTab(r.name);
  updateNav(r.name);

  const sameKey = main.key === r.key;
  if (!force && sameKey && main.version === dataVersion()) {
    // 상세에서 돌아온 경우: 목록을 그대로 두고 보던 위치로.
    window.scrollTo(0, main.scrollY);
    noticeAfterMain(r);
    return;
  }
  if (!force && sameKey && main.refresher) {
    // 상세에서 무엇을 바꾸고 돌아온 경우: 화면을 새로 그리지 않고 그 자리에서 다시 읽는다(스크롤 위치 그대로).
    // 캡처 그리드·거래 목록처럼 이어 불러온 목록은 새로 그리면 보던 곳까지 다시 내려갈 수 없다.
    main.version = dataVersion();
    const y = main.scrollY;
    window.scrollTo(0, y);
    try {
      await main.refresher();
    } catch {
      // 다시 읽지 못하면 보던 내용을 그대로 둔다.
    }
    if (shown === 'main' && main.key === r.key) window.scrollTo(0, y);
    noticeAfterMain(r);
    return;
  }
  const restoreY = sameKey && !force ? main.scrollY : 0;
  main.key = r.key;
  main.version = dataVersion();
  main.refresher = null;
  window.scrollTo(0, 0);
  try {
    await render(els.view, r, ctx);
  } catch (err) {
    showViewError(els.view, err);
  }
  if (restoreY > 0 && shown === 'main' && main.key === r.key) window.scrollTo(0, restoreY);
  noticeAfterMain(r);
}

/** 서버 옮기기·새 소식(F37)을 먼저, 그다음 입력 위치 변경 안내(F31): 로그인한 뒤 본 화면에서 한 번. 사용 안내·올리기·로그인 화면, 다른 창이 열려 있으면 다음 본 화면으로 미룬다. */
function noticeAfterMain(r) {
  const ok = () => active && shown === 'main' && r.name !== 'help' && main.key === r.key;
  if (!ok()) return;
  maybeShowServerNotice({
    canShow: ok,
    after: () => {
      if (ok()) maybeShowRecordNotice({ onRecord: () => ctx.openRecord() });
    },
  });
}

// ---------- 상단·탭 ----------

function fillDatalist(el, items) {
  el.replaceChildren(
    ...items.filter((item) => item && typeof item.name === 'string').map((item) => h('option', { value: item.name })),
  );
}

let chromeTimer = null;

/** 제보 단추의 배지: 답을 기다리는 제보(확인 필요, F38) 수. 모르거나 0이면 숨긴다. */
function syncQuestionBadges(state) {
  const count = active && state && state.count > 0 ? state.count : 0;
  for (const [badge, button] of [[els.reportBadge, els.reportBtn], [els.sideReportBadge, els.sideReport]]) {
    if (!badge || !button) continue;
    badge.textContent = count ? (count > 99 ? '99+' : String(count)) : '';
    badge.hidden = !count;
    if (count) button.setAttribute('aria-label', `버그 제보·기능 요청, 답을 기다리는 제보 ${count}건`);
    else if (button === els.reportBtn) button.setAttribute('aria-label', '버그 제보·기능 요청');
    else button.removeAttribute('aria-label');
  }
}

async function refreshChrome() {
  if (!active) return;
  loadQuestionIssues();
  try {
    const [instruments, tags, dash, tradeTags] = await Promise.all([
      getInstruments(),
      getTags(),
      getDashboard({}).catch(() => null),
      getTradeTags().catch(() => []),
    ]);
    fillDatalist($('dl-trade-tags'), tradeTags);
    // 종목 제안: 사진의 종목 + 거래에만 있는 종목(대소문자·공백만 다른 이름은 하나로).
    const names = [...instruments];
    const seen = new Set(names.filter((item) => item && typeof item.name === 'string').map((item) => foldName(item.name)));
    for (const row of dash && Array.isArray(dash.by_instrument) ? dash.by_instrument : []) {
      if (!row || typeof row.name !== 'string' || !row.name || seen.has(foldName(row.name))) continue;
      seen.add(foldName(row.name));
      names.push({ name: row.name });
    }
    fillDatalist($('dl-instruments'), names);
    fillDatalist($('dl-tags'), tags);
  } catch {
    // 제안 목록이 없어도 입력은 할 수 있다.
  }
}

// ---------- + 기록: 캡처 올리기 / 거래 직접 입력 / 배당금·이자 입력 ----------
// 새 기록의 입구는 여기 하나다(계약 F30). 빈 화면 안내의 기록하기 단추도 이 메뉴를 연다.

/** 열린 화면에 맞춘 기본값: 달력에서 고른 날짜, 종목 상세의 종목(거래·배당금 모두). */
function recordDefaults() {
  const defaults = {};
  if (shown !== 'main') return defaults;
  const r = parseHash();
  if (r.name === 'calendar' && isValidYmd(r.params.get('date'))) defaults.date = r.params.get('date');
  if (r.name === 'instruments' && r.args.length === 1 && r.args[0]) defaults.instrument = r.args[0];
  return defaults;
}

/** 저장하면 보고 있던 목록 화면을 다시 불러와 새 기록이 보이게 한다. 상세·올리기 화면은 입력 중일 수 있으므로 건드리지 않는다. */
function reloadAfterRecord() {
  // 입력 창을 닫으며 되돌린 방문 기록이 정리된 뒤 다시 그린다.
  historySettled().then(() => {
    if (shown === 'main') ctx.reload();
  });
}

function openRecordChooser() {
  const titleId = uid('dlg');
  // 메뉴를 닫기 전에(방문 기록이 되돌려지기 전에) 열린 화면을 본다.
  const defaults = recordDefaults();
  const counts = uploadCounts();
  const left = counts.waiting + counts.uploading;
  const choice = (variant, iconName, title, sub) =>
    h(
      'button',
      { type: 'button', class: `choice ${variant}` },
      h('span', { class: 'choice-icon' }, icon(iconName, { size: variant === 'is-main' ? 28 : 22 })),
      h('span', { class: 'choice-title' }, title),
      h('span', { class: 'choice-sub' }, sub),
    );
  // 이 앱의 주 기능은 캡처 자동 인식이다: 캡처 올리기를 크게 먼저, 직접 입력은 보조로.
  const uploadBtn = choice(
    'is-main',
    'image',
    '캡처 올리기',
    left > 0 ? `올리는 중인 사진 ${left}장이 있습니다.` : '올리면 날짜·종목·거래를 자동으로 읽습니다.',
  );
  const tradeBtn = choice('is-sub', 'pen', '거래 직접 입력', '캡처 없이 직접 적습니다.');
  const dividendBtn = choice('is-sub', 'plus', '배당금·이자 입력', '받은 배당금이나 CMA 이자를 적습니다.');
  const journalBtn = choice('is-sub', 'list', '시장 일지 기록', '코스피·코스닥 지수와 오늘·누적 수익(평가 기준)');
  const monthlyBtn = choice('is-sub', 'list', '월별 투자수익 기록', '증권 앱의 그달 투자수익(평가 기준)');
  const noteBtn = choice('is-sub', 'notebook', '매매 노트 작성', '나의 매매 원칙과 전략을 자유롭게 적습니다.');
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-block' }, '닫기');
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet chooser', 'aria-labelledby': titleId },
    h('h2', { class: 'dialog-title', id: titleId }, '무엇을 기록할까요?'),
    h('div', { class: 'choice-list' }, uploadBtn, tradeBtn, dividendBtn, journalBtn, monthlyBtn, noteBtn),
    cancelBtn,
  );
  const close = openModal(dialog);
  cancelBtn.addEventListener('click', () => close());
  uploadBtn.addEventListener('click', () => {
    close();
    ctx.go('#/upload');
  });
  tradeBtn.addEventListener('click', () => {
    close();
    openTradeDialog({ defaults: { ...defaults }, onSaved: reloadAfterRecord });
  });
  dividendBtn.addEventListener('click', () => {
    close();
    openDividendDialog({ defaults: { ...defaults }, onSaved: reloadAfterRecord });
  });
  journalBtn.addEventListener('click', () => {
    close();
    openJournalDialog({ date: defaults.date, onSaved: reloadAfterRecord, onDeleted: reloadAfterRecord });
  });
  monthlyBtn.addEventListener('click', () => {
    close();
    openMonthlyDialog({ onSaved: reloadAfterRecord, onDeleted: reloadAfterRecord });
  });
  noteBtn.addEventListener('click', () => {
    close();
    openNoteDialog({ onSaved: reloadAfterRecord, onDeleted: reloadAfterRecord });
  });
  uploadBtn.focus();
}

function scheduleChrome() {
  clearTimeout(chromeTimer);
  chromeTimer = setTimeout(refreshChrome, 600);
}

// ---------- 자동 인식이 끝나면 보이는 화면을 새로 읽는다 ----------
// 백그라운드 인식이 거래를 만들어도 화면 캐시는 모른다(올리기 목록이 더는 추적하지 않는 사진도 있다).
// 인식 대기(/api/analysis/status의 pending)가 있는 동안 간격을 늘려 가며 보고, 줄어들면 캐시를 버리고 다시 그린다.

const ANA_FIRST = 3000;
const ANA_MAX = 10000;
let anaTimer = null;
let anaBusy = false;
let anaPending = null;
let anaDelay = ANA_FIRST;

function canRedrawMain() {
  if (shown !== 'main') return false;
  if (document.querySelector('dialog[open]')) return false; // 입력 중인 시트·창
  if (document.body.classList.contains('is-selecting')) return false; // 여러 장 선택 중
  // 확인 화면은 누른 기록과 보내는 중인 확인을 들고 있으므로 다시 그리지 않는다(다음에 열 때 새로 읽는다).
  if (parseHash().name === 'review') return false;
  const focused = document.activeElement;
  // 보고 있는 화면의 입력 칸에 쓰는 중이면 지우지 않는다.
  return !(focused && els.view.contains(focused) && focused.matches('input, textarea, select'));
}

function recognitionFinished() {
  bumpData(); // 홈·달력·통계·모음 캐시를 버린다(onDataChange로 상단 표시도 다시 읽는다).
  if (!canRedrawMain()) return; // 다음에 그 화면을 열 때 새로 읽는다(데이터 버전이 바뀌었다).
  const y = window.scrollY;
  route({ force: true }).then(() => {
    if (shown === 'main') window.scrollTo(0, y);
  });
}

async function watchAnalysis() {
  clearTimeout(anaTimer);
  anaTimer = null;
  if (!active || anaBusy) return;
  // 끝날 때까지 busy로 둔다: recognitionFinished의 bumpData가 이 고리를 하나 더 시작하지 않게.
  anaBusy = true;
  try {
    let status = null;
    try {
      status = await api.analysisStatus();
    } catch {
      status = null;
    }
    if (!active) return;
    const pending = status && Number.isInteger(status.pending) && status.pending >= 0 ? status.pending : null;
    if (pending === null) {
      anaPending = null;
      return;
    }
    const finished = anaPending !== null && pending < anaPending;
    anaPending = pending;
    if (finished) recognitionFinished();
    if (pending > 0) {
      anaTimer = setTimeout(watchAnalysis, document.hidden ? ANA_MAX * 2 : anaDelay);
      anaDelay = Math.min(ANA_MAX, Math.round(anaDelay * 1.3));
    } else {
      anaDelay = ANA_FIRST;
    }
  } finally {
    anaBusy = false;
  }
}

/** 올리기·다시 인식처럼 인식 대기가 생길 수 있는 일 뒤에 부른다. */
function kickAnalysisWatch() {
  anaDelay = ANA_FIRST;
  if (!anaTimer && !anaBusy) watchAnalysis();
}

function stopAnalysisWatch() {
  clearTimeout(anaTimer);
  anaTimer = null;
  anaPending = null;
}

function wireChrome() {
  initHaptics();
  setRecordOpener(openRecordChooser);
  for (const tab of els.tabs) {
    tab.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const name = tab.dataset.tab;
      const rootHash = `#/${name}`;
      // 보고 있는 탭을 다시 누르면 그 탭의 처음으로, 다른 탭이면 마지막으로 보던 곳으로.
      const onThisTab = shown === 'main' && activeTab === name && parseHash().name === name;
      ctx.go(onThisTab ? rootHash : lastTabHash[name] || rootHash);
    });
  }

  const report = () => openIssueSheet({});
  els.reportBtn.addEventListener('click', report);
  els.sideReport.addEventListener('click', report);

  els.recordLink.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openRecordChooser();
  });

  onUploadChange((counts) => {
    const left = counts.waiting + counts.uploading;
    if (left > 0) {
      els.uploadBadge.textContent = String(left);
      els.uploadBadge.hidden = false;
      els.recordLink.setAttribute('aria-label', `기록하기, 남은 사진 ${left}장`);
    } else if (counts.error > 0) {
      els.uploadBadge.textContent = '!';
      els.uploadBadge.hidden = false;
      els.recordLink.setAttribute('aria-label', `기록하기, 올리지 못한 사진 ${counts.error}장`);
    } else {
      els.uploadBadge.hidden = true;
      els.recordLink.setAttribute('aria-label', '기록하기');
    }
  });
  onQuestionIssues(syncQuestionBadges);

  onDataChange(() => {
    scheduleChrome();
    // 올리기·다시 인식 뒤에는 인식 대기가 생긴다. 이미 보고 있으면 그대로 둔다.
    if (!anaTimer) kickAnalysisWatch();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && active && anaPending) kickAnalysisWatch();
  });
}

// ---------- 끌어다 놓기·붙여넣기·공유로 올리기 ----------

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
let sharedWaiting = []; // 로그인 전에 받은 공유 파일(로그인하면 올린다)

function imageFiles(list) {
  return Array.from(list || []).filter((file) => file && (IMAGE_TYPES.includes(file.type) || (!file.type && /\.(jpe?g|png|webp)$/i.test(file.name || ''))));
}

/** 받은 이미지를 올리기 대기열에 넣고 올리기 화면으로 간다. */
function takeFiles(files, how, options) {
  const list = imageFiles(files);
  if (!list.length) {
    toast('JPEG·PNG·WebP 이미지만 올릴 수 있습니다.');
    return;
  }
  addUploadFiles(list, options);
  if (!(shown === 'upload')) ctx.go('#/upload');
  toast(`${how} 캡처 ${list.length}장을 올립니다.`);
}

function wireFileIntake() {
  const hint = $('drop-hint');
  let depth = 0;
  const hasFiles = (event) => Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types || []).includes('Files');
  const setOver = (on) => {
    document.body.classList.toggle('is-dropping', on);
    if (hint) hint.hidden = !on;
  };
  document.addEventListener('dragenter', (event) => {
    if (!active || !hasFiles(event)) return;
    depth += 1;
    setOver(true);
  });
  document.addEventListener('dragleave', (event) => {
    if (!active || !hasFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) setOver(false);
  });
  document.addEventListener('dragover', (event) => {
    if (!active || !hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', (event) => {
    depth = 0;
    setOver(false);
    // 올리기 화면의 놓는 칸이 이미 받았으면 그대로 둔다.
    if (!active || !hasFiles(event) || event.defaultPrevented) return;
    event.preventDefault();
    takeFiles(event.dataTransfer.files, '끌어다 놓은');
  });
  // 붙여넣기: 글을 쓰는 칸이 아닐 때 클립보드의 이미지를 올린다.
  document.addEventListener('paste', (event) => {
    if (!active || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target && target.closest && target.closest('input:not([type=file]), textarea, [contenteditable="true"]')) return;
    const files = imageFiles(event.clipboardData && event.clipboardData.files);
    if (!files.length) return;
    event.preventDefault();
    takeFiles(files, '붙여 넣은', { fileTimestamp: false });
  });
}

/**
 * 갤럭시 '공유'(manifest share_target): 서비스 워커가 받은 파일을 #/upload?share=<토큰>으로 넘긴다.
 * 파일은 서비스 워커 메모리에만 있다가 여기로 한 번 건네지고 지워진다(캐시에 남기지 않는다).
 */
async function takeSharedFiles() {
  const r = parseHash();
  if (r.name !== 'upload' || !r.params.has('share')) return;
  const token = r.params.get('share') || '';
  history.replaceState(history.state, '', '#/upload');
  let files = [];
  if (token && token !== 'none' && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.ready;
      const worker = navigator.serviceWorker.controller || reg.active;
      if (worker) {
        files = await new Promise((resolve) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => resolve([]), 5000);
          channel.port1.onmessage = (event) => {
            clearTimeout(timer);
            resolve(Array.isArray(event.data && event.data.files) ? event.data.files : []);
          };
          worker.postMessage({ type: 'share-take', token }, [channel.port2]);
        });
      }
    } catch {
      files = [];
    }
  }
  if (!files.length) {
    toast('공유한 캡처를 받지 못했습니다. 다시 공유해 주세요.');
    return;
  }
  if (active) takeFiles(files, '공유한');
  else sharedWaiting = sharedWaiting.concat(files); // 로그인하면 이어서 올린다
}

async function logout() {
  const counts = uploadCounts();
  const left = counts.waiting + counts.uploading;
  if (left > 0) {
    const ok = await confirmDialog({
      title: '로그아웃할까요?',
      message: `아직 올리지 않은 사진 ${left}장이 있습니다. 로그아웃하면 올리기 목록이 지워집니다.`,
      confirmLabel: '로그아웃',
      danger: true,
    });
    if (!ok) return;
  }
  try {
    await api.logout();
  } catch (err) {
    // 401은 이미 로그아웃된 상태이므로 그대로 진행한다.
    if (err.status !== 401) {
      toast(err.message);
      return;
    }
  }
  clearRecentCaptureSearches();
  clearCalendarMemory(); // 달력에서 달마다 고른 날짜(이 기기)도 명시적 로그아웃 때 지운다
  leaveApp();
  showAuth('login');
}

function leaveApp() {
  active = false;
  expired = false;
  session.username = null;
  closeModals();
  clearUploads();
  resetData();
  els.view.replaceChildren();
  els.detail.replaceChildren();
  main.key = null;
  detail.id = null;
  detail.ok = false;
  for (const name of TAB_NAMES) delete lastTabHash[name];
  activeTab = 'home';
  stopAnalysisWatch();
  syncQuestionBadges(null);
  document.body.classList.remove('is-selecting');
  $('dl-instruments').replaceChildren();
  $('dl-tags').replaceChildren();
  $('dl-trade-tags').replaceChildren();
}

// ---------- 로그인·최초 계정 ----------

const LEAD = {
  login: '로그인하세요.',
  setup: '처음 사용합니다. 혼자 쓸 계정을 하나 만드세요.',
  setupCode: '처음 사용합니다. 서버 로그에 찍힌 설정 코드를 넣고 혼자 쓸 계정을 하나 만드세요.',
};

// 첫 계정 보호(계약 "인증"): 서버를 켠 PC가 아닌 기기에서 처음 설정하면 설정 코드가 필요하다.
let setupCodeRequired = false;

function syncSetupCode() {
  const field = $('setup-code-field');
  const input = $('setup-code');
  field.hidden = !setupCodeRequired;
  input.required = setupCodeRequired;
}

function formMsg(form) {
  return form.querySelector('.form-msg');
}

const HEADING = { login: '로그인', setup: '계정 만들기' };
const SUBMIT = { login: ['로그인', '로그인하는 중…'], setup: ['계정 만들기', '계정을 만드는 중…'] };

/** 칸 옆(아래)에 오류를 쓴다. 칸에 aria-invalid를 달고 초점을 준다. text가 비면 지운다. */
function fieldError(input, text, { focus = true } = {}) {
  const msg = document.getElementById(`${input.id}-msg`);
  if (msg) msg.textContent = text || '';
  if (text) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  if (text && focus) {
    input.focus();
    if (input.select && input.type !== 'password') input.select();
  }
}

function clearAuthErrors(form) {
  formMsg(form).textContent = '';
  for (const input of form.querySelectorAll('input')) fieldError(input, '', { focus: false });
}

function showAuth(mode, lead) {
  active = false;
  els.boot.hidden = true;
  els.app.hidden = true;
  els.auth.hidden = false;
  els.auth.dataset.mode = mode;
  els.auth.classList.remove('is-typing');
  // 비밀번호는 다시 가린 채로 시작한다.
  for (const btn of els.auth.querySelectorAll('.pw-toggle')) {
    const input = document.getElementById(btn.getAttribute('aria-controls'));
    if (input) input.type = 'password';
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', '비밀번호 보기');
    btn.replaceChildren(icon('eye', { size: 22 }));
  }
  els.loginForm.hidden = mode !== 'login';
  els.setupForm.hidden = mode !== 'setup';
  if (mode === 'setup') syncSetupCode();
  $('auth-heading').textContent = HEADING[mode];
  els.authLead.textContent = lead || (mode === 'setup' && setupCodeRequired ? LEAD.setupCode : LEAD[mode]);
  const form = mode === 'setup' ? els.setupForm : els.loginForm;
  clearAuthErrors(form);
  if (mode === 'login' && session.username && !form.elements.username.value) {
    form.elements.username.value = session.username;
  }
  let first = form.elements.username.value ? form.elements.password : form.elements.username;
  if (mode === 'setup' && setupCodeRequired && !$('setup-code').value) first = $('setup-code');
  // 휴대폰에서는 자판이 갑자기 화면을 덮지 않게 바로 초점을 주지 않는다(누르면 그때).
  if (syncPublicHelp()) return;
  if (!hasCoarsePointer()) first.focus();
}

// ---------- 로그인 전 사용 안내(#/help, 계약 F26) ----------
// 로그인하지 않았을 때 주소가 #/help면 로그인·불러오기 화면 대신 정적 안내를 보인다(링크 없이 글만).

/** 안내를 보여야 하면 보이고 true. 아니면 안내를 걷고 밑의 화면(로그인·불러오기)을 되돌린다. */
function syncPublicHelp() {
  if (!active && parseHash().name === 'help') {
    if (els.guide.hidden) {
      renderHelpPage(els.guide, { loggedIn: false, onBack: leavePublicHelp });
      els.guide.hidden = false;
      window.scrollTo(0, 0);
      const title = els.guide.querySelector('.view-title');
      if (title) title.focus({ preventScroll: true });
    }
    els.auth.hidden = true;
    els.boot.hidden = true;
    return true;
  }
  if (!els.guide.hidden) {
    els.guide.hidden = true;
    els.guide.replaceChildren();
    if (!active) {
      if (els.auth.dataset.mode) els.auth.hidden = false;
      else els.boot.hidden = false;
    }
  }
  return false;
}

function leavePublicHelp() {
  if (historyIndex > 0) {
    history.back();
    return;
  }
  history.replaceState({ idx: historyIndex }, '', '#/home');
  syncPublicHelp();
  const heading = $('auth-heading');
  if (!els.auth.hidden && heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
}

/** 제목 옆 작은 판(제보 17). 앱 안이면 사용자 에이전트의 앱 판, 브라우저면 서버 판(GET /api/version). 모르면 숨긴다. */
let brandVersionShown = false;
function showBrandVersion() {
  if (brandVersionShown) return;
  const put = (v) => {
    brandVersionShown = Boolean(v);
    for (const node of document.querySelectorAll('.brand-version')) {
      node.textContent = v ? `v${versionText(v)}` : '';
      node.hidden = !v;
    }
  };
  if (inApp()) {
    put(appVersion());
    brandVersionShown = true;
    return;
  }
  getVersion().then(
    (v) => put(v && parseVersion(v.version)),
    () => {},
  );
}

function enterApp(username) {
  const resumed = expired;
  expired = false;
  active = true;
  session.username = username;
  els.auth.hidden = true;
  els.boot.hidden = true;
  els.guide.hidden = true;
  els.guide.replaceChildren();
  els.app.hidden = false;
  els.loginForm.reset();
  els.setupForm.reset();
  showBrandVersion();
  kickAnalysisWatch();
  if (resumed && hasSuspendedModals()) {
    // 입력하던 창(거래 시트 등)이 있으면: 밑의 화면을 그대로 두고 그 창을 입력하던 그대로 다시 띄운다.
    resumeUploads();
    refreshChrome();
    route({ keepDetail: true, keepModals: true });
    resumeModals();
  } else if (resumed) {
    // 로그인이 끊겼다가 돌아온 경우: 목록은 다시 불러오고, 열려 있던 상세(입력 중인 폼)와 올리기 목록은 그대로 둔다.
    main.key = null;
    resumeUploads();
    refreshChrome();
    route({ keepDetail: true });
  } else {
    refreshChrome();
    route({ force: true });
  }
  // 로그인 전에 공유로 받은 캡처가 있으면 이제 올린다.
  if (sharedWaiting.length) {
    const files = sharedWaiting;
    sharedWaiting = [];
    setTimeout(() => takeFiles(files, '공유한'), 0);
  }
}

/** 보내는 동안: 칸·단추를 막고 단추 글자를 바꾼다(aria-busy). */
function setBusy(form, busy) {
  for (const control of form.querySelectorAll('input, button')) control.disabled = busy;
  const submit = form.querySelector('.auth-submit');
  const mode = form === els.setupForm ? 'setup' : 'login';
  if (submit) {
    submit.textContent = SUBMIT[mode][busy ? 1 : 0];
    submit.classList.toggle('is-loading', busy);
    if (busy) submit.setAttribute('aria-busy', 'true');
    else submit.removeAttribute('aria-busy');
  }
}

/** 비밀번호 칸 오른쪽의 보기/숨기기 단추. */
function addPasswordToggles() {
  for (const wrap of document.querySelectorAll('#auth .pw-wrap')) {
    const input = wrap.querySelector('input');
    const btn = h('button', { type: 'button', class: 'icon-btn pw-toggle', 'aria-label': '비밀번호 보기', 'aria-pressed': 'false', 'aria-controls': input.id }, icon('eye', { size: 22 }));
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? '비밀번호 숨기기' : '비밀번호 보기');
      btn.replaceChildren(icon(show ? 'eyeOff' : 'eye', { size: 22 }));
      // 커서를 끝에 둔 채 칸에 초점을 돌려준다.
      input.focus();
      const end = input.value.length;
      try {
        input.setSelectionRange(end, end);
      } catch {
        // 커서를 옮길 수 없으면 넘어간다.
      }
    });
    wrap.append(btn);
  }
}

/**
 * 휴대폰에서 칸을 누르면(자판이 올라오면) 위쪽 소개를 한 줄로 줄여 입력 칸과 단추가 보이게 한다.
 * 화면이 낮은 기기는 CSS(max-height)로도 줄인다.
 */
function wireAuthTyping() {
  const auth = els.auth;
  auth.addEventListener('focusin', (event) => {
    if (!event.target.matches('input')) return;
    if (hasCoarsePointer()) auth.classList.add('is-typing');
    // 자판이 다 올라온 뒤: 누르는 단추가 보이게 내리고, 그래도 입력 중인 칸이 가려지지 않게 맞춘다.
    setTimeout(() => {
      const form = event.target.form;
      const submit = form && form.querySelector('.auth-submit');
      if (submit) submit.scrollIntoView({ block: 'nearest' });
      event.target.scrollIntoView({ block: 'nearest' });
    }, 250);
  });
  auth.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!auth.contains(document.activeElement) || !document.activeElement.matches('input, .pw-toggle')) auth.classList.remove('is-typing');
    }, 0);
  });
}

function wireAuth() {
  addPasswordToggles();
  wireAuthTyping();
  // 칸을 고치면 그 칸의 오류를 지운다.
  for (const form of [els.loginForm, els.setupForm]) {
    form.addEventListener('input', (event) => {
      if (event.target.matches('input')) fieldError(event.target, '', { focus: false });
      formMsg(form).textContent = '';
    });
  }

  els.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = els.loginForm;
    const msg = formMsg(form);
    const userIn = form.elements.username;
    const pwIn = form.elements.password;
    const username = userIn.value.trim();
    const password = pwIn.value;
    clearAuthErrors(form);
    if (!username) {
      fieldError(userIn, '사용자 이름을 입력하세요.');
      return;
    }
    if (!password) {
      fieldError(pwIn, '비밀번호를 입력하세요.');
      return;
    }
    setBusy(form, true);
    try {
      const res = await api.login(username, password);
      setBusy(form, false);
      enterApp(typeof res.username === 'string' ? res.username : username);
    } catch (err) {
      setBusy(form, false);
      // 사용자 이름·비밀번호가 맞지 않음(401)은 비밀번호 칸 옆에, 그 밖(시도 제한·연결)은 단추 위에.
      if (err.status === 401) fieldError(pwIn, err.message);
      else {
        msg.textContent = err.message;
        pwIn.focus();
      }
    }
  });

  els.setupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = els.setupForm;
    const msg = formMsg(form);
    const userIn = form.elements.username;
    const pwIn = form.elements.password;
    const againIn = form.elements.password2;
    const codeInput = $('setup-code');
    const username = userIn.value.trim();
    const password = pwIn.value;
    const again = againIn.value;
    clearAuthErrors(form);
    // 붙여 넣은 '1234 5678'·'1234-5678'도 받는다.
    const code = codeInput.value.replace(/[\s-]+/g, '');
    if (setupCodeRequired && !/^\d{8}$/.test(code)) {
      fieldError(codeInput, '설정 코드 숫자 8자리를 넣으세요.');
      return;
    }
    const nameLength = [...username].length;
    if (nameLength < 2 || nameLength > 40) {
      fieldError(userIn, '사용자 이름은 2~40자로 입력하세요.');
      return;
    }
    if ([...password].length < 10) {
      fieldError(pwIn, '비밀번호는 10자 이상으로 입력하세요.');
      return;
    }
    if (password !== again) {
      fieldError(againIn, '비밀번호가 서로 다릅니다.');
      return;
    }
    setBusy(form, true);
    try {
      const res = await api.setup(username, password, setupCodeRequired ? code : null);
      setBusy(form, false);
      enterApp(typeof res.username === 'string' ? res.username : username);
    } catch (err) {
      setBusy(form, false);
      if (err.status === 409) {
        form.reset();
        showAuth('login', '이미 계정이 있습니다. 로그인하세요.');
      } else if (err.status === 403) {
        // 코드가 틀렸거나, 이 기기에서는 코드가 필요한데 칸이 없었다.
        const wasShown = setupCodeRequired;
        setupCodeRequired = true;
        syncSetupCode();
        els.authLead.textContent = LEAD.setupCode;
        fieldError(
          codeInput,
          wasShown
            ? '설정 코드가 맞지 않습니다. 서버 로그에 찍힌 숫자 8자리를 다시 확인하세요. 다섯 번 틀리면 새 코드가 로그에 찍힙니다.'
            : '이 기기에서는 설정 코드가 필요합니다. 서버 로그에 찍힌 숫자 8자리를 넣으세요.',
        );
      } else {
        msg.textContent = err.message;
      }
    }
  });
}
// ---------- 시작 ----------

async function checkStatus() {
  els.auth.hidden = true;
  els.app.hidden = true;
  els.boot.hidden = false;
  els.bootRetry.hidden = true;
  els.bootMsg.textContent = '불러오는 중…';
  syncPublicHelp();
  let status;
  try {
    status = await api.authStatus();
  } catch (err) {
    // 오프라인이거나 서버가 꺼져 있으면(서비스 워커가 화면 껍데기만 보여 준 경우 포함) 이 화면이 뜬다.
    els.bootMsg.textContent =
      err.status === 0 ? '서버에 연결할 수 없습니다. 네트워크와 서버가 켜져 있는지 확인한 뒤 다시 시도하세요.' : err.message;
    els.bootRetry.hidden = false;
    syncPublicHelp();
    return;
  }
  setupCodeRequired = Boolean(status.setup_required && status.setup_code_required === true);
  if (status.setup_required) showAuth('setup');
  else if (!status.authenticated) showAuth('login');
  else enterApp(typeof status.username === 'string' ? status.username : '');
}

function boot() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  if (history.state && typeof history.state.idx === 'number') historyIndex = history.state.idx;
  else history.replaceState({ idx: 0 }, '');

  wireAuth();
  wireChrome();
  wireFileIntake();
  initUpload(els.upload);
  els.bootRetry.addEventListener('click', checkStatus);
  takeSharedFiles();
  initServerMove();

  setUnauthorizedHandler(() => {
    if (!active) return;
    expired = true;
    // 열려 있던 창(입력 중인 거래 시트 등)이 로그인 화면을 가리지 않게 내려 둔다. 다시 로그인하면 그대로 다시 뜬다.
    suspendModals();
    showAuth('login', '로그인이 끊겼습니다. 다시 로그인하면 하던 일을 이어서 합니다.');
  });
  initPwa();

  window.addEventListener('hashchange', () => {
    const before = historyIndex;
    syncHistoryIndex();
    if (!active) {
      syncPublicHelp();
      return;
    }
    route({ nav: historyIndex < before ? 'back' : 'forward' });
  });

  checkStatus();
}

boot();
