// 제보의 GitHub Issues 연동(계약 F16·F17): 제보 상세의 'GitHub 공개' 카드와 등록 시트(쓰기 → 미리보기 확인 → 게시).
// - F17: 서버가 정한 게시 방식(author_kind: app|user|null)을 시트의 공개 범위 아래 '게시자'로 보인다. 계정 이름은 받지도 보이지도 않는다.
// - 원래 제보(제목·내용·처리 내용·함께 보낸 정보·연결 캡처·첨부)는 여기서 읽지도 보내지도 않는다.
//   공개 제목·요약은 빈칸에서 따로 쓰고, 서버가 만든 미리보기를 확인한 뒤 명시적으로 게시한다.
// - 화면은 GitHub를 직접 부르지 않는다(CSP default-src 'self'). 이 서버의 API만 쓰고 GitHub로는 링크로만 간다.
// - 결과를 모를 때(unknown)는 다시 만들지 않는다. '원격 상태 확인'으로 서버가 표지를 대조하게 한다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { confirmDialog, focusSheetStart, openModal, toast } from './components.js';
import { formatDateTime } from './dates.js';
import { icon } from './icons.js';

const TITLE_MAX = 120;
const SUMMARY_MAX = 5000;
const INTEGRATION_FRESH_MS = 60000;

const KIND_TEXT = { bug: '버그', request: '요청' };
const LABEL_TEXT = { bug: 'bug', request: 'enhancement' };
const LOCAL_STATUS_TEXT = { open: '열림', in_progress: '처리 중', question: '확인 필요', done: '처리됨', wontfix: '안 하기로 함' };

// 연동을 쓸 수 없는 이유(GET /api/integrations/github의 reason). 값·경로·계정은 보이지 않는다.
const REASON_TEXT = {
  disabled: '이 서버에서 GitHub 연동이 꺼져 있습니다.',
  unconfigured: '이 서버에 GitHub 저장소나 자격 증명이 설정되지 않았습니다.',
  authentication: 'GitHub 인증에 실패했습니다. 서버의 자격 증명을 확인해 주세요.',
  permission: '대상 저장소에 이슈를 쓸 권한이 없습니다.',
  rate_limit: 'GitHub 요청 한도에 걸렸습니다. 잠시 뒤 다시 확인해 주세요.',
  unreachable: 'GitHub에 연결하지 못했습니다.',
  issues_disabled: '대상 저장소의 Issues가 꺼져 있습니다.',
};

// 상태 객체의 error_code(계약 F16의 15개 값). 외부 응답 원문이 아니므로 그대로 풀어 보인다. 모르는 값은 일반 문구.
const ERROR_TEXT = {
  disabled: '이 서버에서 GitHub 연동이 꺼져 있어 보내지 않았습니다.',
  unconfigured: 'GitHub 저장소나 자격 증명이 설정되지 않아 보내지 않았습니다.',
  authentication: 'GitHub 인증에 실패했습니다.',
  permission: '대상 저장소에 쓸 권한이 없습니다.',
  rate_limit: 'GitHub 요청 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요.',
  not_found: 'GitHub에서 대상을 찾지 못했습니다. 새로 만들지 않았습니다.',
  gone: 'GitHub에서 글이 지워졌습니다. 새로 만들지 않았습니다.',
  validation: 'GitHub가 입력을 받아들이지 않았습니다. 공개 제목·요약을 확인해 주세요.',
  unreachable: 'GitHub에 연결하지 못했습니다.',
  timeout: 'GitHub 응답이 늦어 결과를 확인하지 못했습니다.',
  issues_disabled: '대상 저장소의 Issues가 꺼져 있습니다.',
  repository_changed: '서버에 설정된 저장소가 이 제보를 연결한 저장소와 다릅니다.',
  unknown: '응답을 받지 못해 결과를 모릅니다.',
  invalid_response: 'GitHub 응답을 읽지 못했습니다.',
  upstream: 'GitHub 쪽에서 요청을 처리하지 못했습니다.',
};

// 권한 문제(permission)가 GitHub 앱 방식에서 나면 대개 앱이 대상 저장소에 설치되지 않았거나 이슈 쓰기 권한이 빠진 것이다(계약 F17).
// 개인 계정 방식에는 맞지 않는 안내이므로 author_kind가 'app'일 때만 덧붙인다.
const APP_PERMISSION_HINT = 'GitHub 앱이 이 저장소에 설치되어 있는지 확인해 주세요.';

function withAppHint(text, code, authorKind) {
  return code === 'permission' && authorKind === 'app' ? `${text} ${APP_PERMISSION_HINT}` : text;
}

function errorText(code, authorKind) {
  if (typeof code !== 'string' || !code) return '';
  return withAppHint(ERROR_TEXT[code] || 'GitHub 요청이 실패했습니다.', code, authorKind);
}

/**
 * 누구 이름으로 GitHub에 올라가는가(계약 F17 author_kind). 서버 설정으로만 정해진다.
 * null·빠짐(옛 서버)·모르는 값이면 ''을 돌려주고 화면에 표시하지 않는다.
 */
function authorText(authorKind) {
  if (authorKind === 'app') return '매매모아 GitHub 앱(봇)';
  if (authorKind === 'user') return '서버에 설정된 GitHub 개인 계정(계정 이름이 공개됩니다)';
  return '';
}

/** 응답에 author_kind가 있으면 그 값, 없으면(옛 서버) undefined. */
function authorKindOf(obj) {
  return obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, 'author_kind') ? obj.author_kind : undefined;
}

function visibilityText(visibility) {
  if (visibility === 'public') return '공개 저장소 · 누구나 볼 수 있습니다';
  if (visibility === 'private') return '비공개 저장소 · 저장소 권한이 있는 사람만 봅니다';
  return '공개 범위를 확인하지 못했습니다';
}

function remoteStateText(state, reason) {
  if (state === 'open') return '열림';
  if (state === 'closed') {
    if (reason === 'completed') return '닫힘(완료)';
    if (reason === 'not_planned') return '닫힘(하지 않기로 함)';
    return '닫힘';
  }
  return '';
}

/** 로컬 상태가 GitHub에서 어떻게 되는지(계약 상태 대응). */
function desiredFromLocal(status) {
  if (status === 'done') return remoteStateText('closed', 'completed');
  if (status === 'wontfix') return remoteStateText('closed', 'not_planned');
  return remoteStateText('open', null);
}

function safeUrl(url) {
  return typeof url === 'string' && /^https:\/\/github\.com\/[^\s]+$/.test(url) ? url : null;
}

function numberOf(status) {
  return status && Number.isInteger(status.number) && status.number > 0 ? status.number : null;
}

// ---------- 연동 상태(서버 설정) ----------

let integrationCache = null; // {at, promise}

/** GET /api/integrations/github. 자격 증명을 확인하므로 1분 동안은 같은 결과를 쓴다. */
function getIntegration(force = false) {
  if (!force && integrationCache && Date.now() - integrationCache.at < INTEGRATION_FRESH_MS) return integrationCache.promise;
  const promise = api.githubIntegration().catch((err) => {
    if (integrationCache && integrationCache.promise === promise) integrationCache = null;
    throw err;
  });
  integrationCache = { at: Date.now(), promise };
  return promise;
}

// ---------- 상세의 GitHub 공개 카드 ----------

/**
 * 제보 상세에 붙이는 카드. el은 한 번 만들어 다시 그릴 때도 같은 것을 쓴다.
 * setIssue(issue): 로컬 제보가 바뀌었을 때(고치기·다시 열기) 상태를 다시 읽는다.
 * deleteNote(): 지우기 확인에 덧붙일 문구('' = 일반 제보). isSending(): 전송 중이면 지우기를 막는다.
 */
export function githubCard(initialIssue, { onBusyChange } = {}) {
  let issue = initialIssue;
  let status = null; // GET /api/issues/{id}/github 결과
  let statusError = null; // 상태를 읽지 못한 이유(ApiError)
  let integration = null;
  let integrationError = null;
  let busy = false;
  let disposed = false;
  let loadToken = 0;

  const el = h('section', { class: 'card detail-panel gh-card', 'aria-label': 'GitHub 공개' });
  const msg = h('p', { class: 'form-msg', role: 'status' });

  function say(text, isError = false) {
    msg.textContent = text || '';
    msg.classList.toggle('is-error', Boolean(text) && isError);
  }

  // ----- 초점: 카드를 다시 그려도 누르던 단추(또는 GitHub 링크)로 돌려준다 -----
  let focusWish = null; // null | 단추 이름 | 'link'

  function captureFocus() {
    const active = document.activeElement;
    if (!active || !el.contains(active)) return false;
    if (active.matches('button, a')) focusWish = active.classList.contains('gh-link') ? 'link' : active.textContent.trim();
    return true;
  }

  function applyFocus() {
    if (focusWish === null) return;
    const target = focusWish === 'link'
      ? el.querySelector('.gh-link')
      : [...el.querySelectorAll('button')].find((b) => b.textContent.trim() === focusWish);
    if (target && !target.disabled) {
      target.focus({ preventScroll: true });
      focusWish = null;
      return;
    }
    // 단추가 잠겨 있으면(요청 중) 카드 제목에 잠시 두고, 끝난 뒤 다시 그릴 때 그 단추로 돌려준다.
    // 잠긴 동안 GitHub 링크에 두면 다음 그리기가 링크를 새 목표로 읽어 단추로 돌아오지 못한다.
    // 단추가 아예 없어졌으면(요청 중 아님) GitHub 링크, 없으면 카드 제목에 둔다.
    const fallback = busy ? el.querySelector('h2') : el.querySelector('.gh-link') || el.querySelector('h2');
    if (fallback) fallback.focus({ preventScroll: true });
    if (!busy) focusWish = null;
  }

  /** 상세 화면에 알린다(지우기 잠금 갱신). 상세가 카드를 다시 끼워 넣어도 카드 안의 초점을 지킨다. */
  function notifyParent() {
    if (!onBusyChange) return;
    const active = document.activeElement;
    const inside = active && el.contains(active) ? active : null;
    onBusyChange(busy);
    if (inside && inside.isConnected && document.activeElement !== inside) inside.focus({ preventScroll: true });
  }

  function setBusy(value) {
    busy = value;
    paint();
    notifyParent();
  }

  async function load({ forceIntegration = false } = {}) {
    const token = ++loadToken;
    const [s, i] = await Promise.allSettled([api.issueGithub(issue.id), getIntegration(forceIntegration)]);
    if (disposed || token !== loadToken) return;
    status = s.status === 'fulfilled' && s.value && typeof s.value === 'object' ? s.value : null;
    statusError = s.status === 'rejected' ? s.reason : null;
    integration = i.status === 'fulfilled' && i.value && typeof i.value === 'object' ? i.value : null;
    integrationError = i.status === 'rejected' ? i.reason : null;
    paint();
    notifyParent();
  }

  const ready = () => Boolean(integration && integration.enabled === true && integration.available === true);
  const state = () => (status && typeof status.state === 'string' ? status.state : null);

  function integrationNote() {
    if (integrationError) return h('p', { class: 'notice' }, 'GitHub 연동 상태를 확인하지 못했습니다. 기존 제보는 그대로 쓸 수 있습니다.');
    if (!integration) return null;
    if (integration.enabled !== true) return h('p', { class: 'notice' }, `${REASON_TEXT.disabled} 기존 제보는 그대로 쓸 수 있습니다.`);
    if (integration.available !== true) {
      const reason = withAppHint(REASON_TEXT[integration.reason] || 'GitHub 연동을 지금 쓸 수 없습니다.', integration.reason, authorKindOf(integration));
      return h('p', { class: 'notice' }, `${reason} 기존 제보는 그대로 쓸 수 있습니다.`);
    }
    return null;
  }

  function stateLine() {
    const s = state();
    const num = numberOf(status);
    if (s === 'unpublished') return 'GitHub에 올리지 않았습니다. 원문과 스크린샷은 이 서버에만 있습니다.';
    if (s === 'sending') return 'GitHub에 보내는 중입니다. 끝날 때까지 GitHub 단추와 이 제보의 지우기는 잠깁니다.';
    if (s === 'published') return num ? `GitHub #${num}로 공개되어 있습니다.` : 'GitHub에 공개되어 있습니다.';
    if (s === 'unknown') {
      return '응답을 받지 못해 GitHub에 글이 만들어졌는지 모릅니다. 중복을 막기 위해 다시 만들지 않습니다. ‘원격 상태 확인’으로 대조해 주세요.';
    }
    if (s === 'failed') {
      const why = errorText(status.error_code, authorKindOf(integration)) || 'GitHub 요청이 실패했습니다.';
      return num ? `${why} GitHub #${num} 글은 그대로 연결되어 있습니다.` : `${why} GitHub에는 글이 만들어지지 않았습니다.`;
    }
    return '';
  }

  function paint(opts = {}) {
    if (disposed) return;
    const had = captureFocus();
    if (opts.focus) focusWish = opts.focus;
    render();
    if (had || focusWish !== null) applyFocus();
  }

  function render() {
    const s = state();
    const num = numberOf(status);
    const url = safeUrl(status && status.url);
    const head = h('h2', { class: 'section-title', tabindex: '-1' }, 'GitHub 공개');

    if (!status && !statusError) {
      el.replaceChildren(head, h('p', { class: 'list-status', role: 'status' }, 'GitHub 연결 상태를 읽는 중…'));
      return;
    }
    if (!status) {
      // 상태를 읽지 못했다. 404는 연동이 없는 서버이므로 조용히 안내만 한다.
      const text = statusError && statusError.status === 404
        ? '이 서버는 GitHub 연동을 지원하지 않습니다. 기존 제보는 그대로 쓸 수 있습니다.'
        : `GitHub 연결 상태를 읽지 못했습니다. ${(statusError && statusError.message) || ''}`.trim();
      el.replaceChildren(head, h('p', { class: 'hint' }, text),
        h('div', { class: 'detail-actions' }, h('button', { type: 'button', class: 'btn', disabled: busy, onclick: () => load({ forceIntegration: true }) }, '다시 읽기')),
        msg);
      return;
    }

    // 앱 번호와 GitHub 번호를 따로 보인다.
    const ids = h(
      'p',
      { class: 'gh-ids' },
      h('span', { class: 'badge' }, `제보 ${issue.id}`),
      num
        ? url
          ? h('a', { class: 'gh-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, `GitHub #${num}`, icon('external', { size: 16 }))
          : h('span', { class: 'badge badge-info' }, `GitHub #${num}`)
        : null,
    );

    const rows = [];
    const repo = typeof status.repository === 'string' && status.repository ? status.repository : integration && integration.repository;
    if (repo) rows.push(h('dt', null, '저장소'), h('dd', null, repo));
    if (integration && integration.visibility !== undefined) rows.push(h('dt', null, '공개 범위'), h('dd', null, visibilityText(integration.visibility)));
    const remote = remoteStateText(status.remote_state, status.remote_state_reason);
    if (num && remote) rows.push(h('dt', null, 'GitHub 상태'), h('dd', null, remote));
    if (num) rows.push(h('dt', null, '앱 상태'), h('dd', null, `${KIND_TEXT[issue.kind] || ''} · ${LOCAL_STATUS_TEXT[issue.status] || ''}`));
    const checked = formatDateTime(status.synced_at);
    if (checked) rows.push(h('dt', null, '마지막 확인'), h('dd', null, checked));
    const linkedElsewhere = num && integration && typeof integration.repository === 'string' && repo && integration.repository !== repo;

    const notes = [];
    if (linkedElsewhere) notes.push(h('p', { class: 'notice' }, `이 제보는 ${repo}에 연결되어 있어 지금 설정된 저장소로는 보내지 않습니다.`));
    if (num && status.needs_sync === true && s === 'published') {
      notes.push(h('p', { class: 'notice notice-soft' }, '앱의 종류·상태가 GitHub와 다릅니다. ‘GitHub에 상태 반영’으로 맞출 수 있습니다(공개 요약과 원문은 다시 보내지 않습니다).'));
    }
    const iNote = integrationNote();
    if (iNote) notes.push(iNote);

    const canWrite = ready() && !busy && !linkedElsewhere;
    const actions = [];
    if (s === 'unpublished' || (s === 'failed' && !num)) {
      actions.push(h('button', { type: 'button', class: 'btn btn-primary', disabled: !canWrite, onclick: () => openSheet() },
        icon('external', { size: 18 }), s === 'failed' ? '다시 등록' : '등록'));
    }
    if ((s === 'published' || s === 'failed') && num) {
      actions.push(
        h('button', { type: 'button', class: 'btn', disabled: !canWrite, onclick: () => openSheet() }, icon('edit', { size: 18 }), '공개 요약 변경'),
        h('button', { type: 'button', class: `btn${status.needs_sync === true ? ' btn-primary' : ''}`, disabled: !canWrite, onclick: syncState }, 'GitHub에 상태 반영'),
      );
    }
    if ((num || s === 'unknown') && s !== 'sending') {
      actions.push(h('button', { type: 'button', class: 'btn', disabled: !ready() || busy, onclick: refresh }, icon('refresh', { size: 18 }), '원격 상태 확인'));
    }
    if (s === 'sending') {
      // 전송 중에는 쓰기 단추를 모두 잠근다. 서버를 부르지 않고 이 서버의 상태만 다시 읽는다.
      actions.push(h('button', { type: 'button', class: 'btn', disabled: busy, onclick: () => load() }, icon('refresh', { size: 18 }), '상태 다시 읽기'));
    }

    el.replaceChildren(
      ...[
        head,
        ids,
        h('p', { class: s === 'failed' || s === 'unknown' ? 'gh-state is-warn' : 'gh-state', role: 'status' }, stateLine()),
        rows.length ? h('dl', { class: 'info gh-info' }, rows) : null,
        ...notes,
        actions.length ? h('div', { class: 'detail-actions' }, actions) : null,
        msg,
      ].filter(Boolean),
    );
  }

  /** 서버에 보낸 뒤: 응답이 있으면 그 상태로, 없으면(오류) 서버의 상태를 다시 읽어 실패/미확인을 보인다. */
  async function run(action, { pending, done }) {
    if (busy) return null;
    say(pending);
    setBusy(true);
    try {
      const next = await action();
      if (next && typeof next === 'object') status = next;
      setBusy(false);
      say(typeof done === 'function' ? done(status) : done);
      return status;
    } catch (err) {
      setBusy(false);
      if (err && err.status === 0) {
        say('연결이 끊겨 결과를 모릅니다. 연결되면 ‘상태 다시 읽기’로 확인해 주세요. 중복을 막기 위해 다시 보내지 않았습니다.', true);
      } else {
        say((err && err.message) || 'GitHub 요청이 실패했습니다.', true);
      }
      await load();
      return null;
    }
  }

  function refresh() {
    const before = state();
    run(() => api.refreshIssueGithub(issue.id), {
      pending: '원격 상태를 확인하는 중…',
      done: (s) => {
        if (before === 'unknown' && s.state === 'published' && numberOf(s)) return `GitHub #${numberOf(s)}와 연결했습니다(이미 만들어져 있던 글입니다).`;
        if (s.state === 'unknown') return 'GitHub에서 이 제보의 글을 찾지 못했습니다. 중복을 막기 위해 새로 만들지 않습니다.';
        return '원격 상태를 확인했습니다.';
      },
    });
  }

  async function syncState() {
    if (busy) return;
    const num = numberOf(status);
    const ok = await confirmDialog({
      title: `GitHub #${num}에 상태를 반영할까요?`,
      message: `앱의 종류(${KIND_TEXT[issue.kind] || ''} → 라벨 ${LABEL_TEXT[issue.kind] || ''})와 상태(${LOCAL_STATUS_TEXT[issue.status] || ''} → GitHub ${desiredFromLocal(issue.status)})만 보냅니다. 공개 요약과 제보 원문은 보내지 않습니다.`,
      confirmLabel: '상태 반영',
    });
    if (!ok || disposed) return;
    run(() => api.syncIssueGithub(issue.id), { pending: 'GitHub에 상태를 반영하는 중…', done: '' }).then((s) => {
      if (s && s.state === 'published') toast(`GitHub #${numberOf(s)}에 상태를 반영했습니다.`);
    });
  }

  function openSheet() {
    if (busy || !ready()) return;
    openGithubSheet({
      issue,
      status,
      integration,
      onPublished: (next) => {
        status = next;
        say('');
        // 시트를 연 단추는 다시 그리면 사라진다. 초점은 새 GitHub 링크로(없으면 카드 제목으로) 옮긴다.
        paint({ focus: 'link' });
        notifyParent();
      },
      onUncertain: () => load(),
    });
  }

  paint();
  load();

  return {
    el,
    setIssue(next) {
      issue = next;
      load();
    },
    // 서버가 전송 중이거나 이 화면의 GitHub 요청(원격 확인·상태 반영)이 진행 중이면 참. 그동안 지우기를 잠근다.
    isSending: () => busy || state() === 'sending',
    /** 지우기 확인에 덧붙일 문구. 일반 제보(미등록·번호 없는 실패)는 ''. */
    deleteNote() {
      const s = state();
      const num = numberOf(status);
      if (num) return `GitHub #${num} 글은 지워지거나 닫히지 않고 그대로 남습니다.`;
      if (s === 'unknown') return 'GitHub에 글이 만들어졌을 수 있습니다. 있다면 지워지거나 닫히지 않고 그대로 남습니다.';
      if (!status && statusError && statusError.status !== 404) return 'GitHub 연결 상태를 확인하지 못했습니다. 연결된 글이 있다면 GitHub에는 그대로 남습니다.';
      return '';
    },
    dispose() {
      disposed = true;
    },
  };
}

// ---------- 등록 시트(쓰기 → 확인 → 게시) ----------

const MARKER = /^\s*<!--\s*maemaemoa:[^>]*-->\s*$/;

/** 미리보기 본문에서 숨은 대응 표지 줄을 떼어 낸다(화면에는 접어서 보인다). */
function splitMarker(body) {
  const lines = String(body || '').split('\n');
  const visible = [];
  const hidden = [];
  for (const line of lines) (MARKER.test(line) ? hidden : visible).push(line);
  while (visible.length && !visible[visible.length - 1].trim()) visible.pop();
  return { visible: visible.join('\n'), hidden: hidden.join('\n') };
}

function openGithubSheet({ issue, status, integration, onPublished, onUncertain }) {
  const existing = numberOf(status);
  // 새 등록은 빈칸에서 시작한다. 기존 링크의 '공개 요약 변경'은 이미 승인해 공개한 입력에서 시작한다(원문이 아니다).
  const startTitle = existing && typeof status.title === 'string' ? status.title : '';
  const startSummary = existing && typeof status.summary === 'string' ? status.summary : '';
  let step = 'write';
  let preview = null;
  let saving = false;
  let asking = false;
  const titleId = uid('dlg');

  // 새 등록 시트의 제목은 단추와 같은 '등록'이다. GitHub에 공개된다는 것은 바로 아래 저장소·공개 범위 안내가 보여 준다.
  const heading = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, existing ? `GitHub #${existing} 공개 요약 변경` : '등록');
  const repo = (integration && integration.repository) || (status && status.repository) || '';
  // 쓰기 전에도 누구 이름으로 올라가는지 알린다(개인 계정이면 계정 이름이 공개된다). 옛 서버처럼 값이 없으면 줄을 두지 않는다.
  const author = authorText(authorKindOf(integration));
  const scope = h(
    'div',
    { class: 'notice gh-scope' },
    h('p', null, `GitHub ${repo ? `${repo} · ` : '· '}${visibilityText(integration && integration.visibility)}`),
    author ? h('p', null, `게시자: ${author}`) : null,
    h('p', null, '여기에 쓴 공개 제목과 요약만 GitHub에 올라갑니다. 금융·계정 정보 없이 기술적인 설명만 적어 주세요.'),
  );

  const titleIn = h('input', { type: 'text', class: 'input', id: uid('i'), maxlength: TITLE_MAX, autocomplete: 'off', enterkeyhint: 'next', value: startTitle });
  const titleMsg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
  titleIn.setAttribute('aria-describedby', titleMsg.id);
  const summaryIn = h('textarea', { class: 'input issue-body-input', id: uid('i'), rows: 7, maxlength: SUMMARY_MAX, value: startSummary });
  const summaryMsg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
  summaryIn.setAttribute('aria-describedby', summaryMsg.id);
  summaryIn.placeholder = '예: 달력의 년 보기에서 2029년 다음으로 넘어가지 않습니다. 0.10.0, 안드로이드 앱.';
  titleIn.placeholder = '예: 달력 년 보기에서 다음 10년으로 넘어가지 않음';

  const notSent = h(
    'p',
    { class: 'hint' },
    '보내지 않는 것: 제보 원문(제목·내용·처리 내용), 스크린샷, 함께 보낸 정보, 연결한 캡처, 계정·서버 주소.',
  );
  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const nextBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '미리보기');
  const writeForm = h(
    'form',
    { class: 'form sheet-form', novalidate: true },
    scope,
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: titleIn.id }, '공개 제목 (1~120자)'), titleIn, titleMsg),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: summaryIn.id }, '공개 기술 요약 (1~5000자)'), summaryIn, summaryMsg),
    notSent,
    formMsg,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, nextBtn),
  );

  // 확인 단계
  const pvRepo = h('dd');
  const pvScope = h('dd');
  // 게시자(계약 F17): 공개 범위 바로 아래. author_kind가 null이거나 없으면(옛 서버) 줄째 숨긴다.
  const pvAuthorTerm = h('dt', { hidden: true }, '게시자');
  const pvAuthor = h('dd', { hidden: true });
  const pvState = h('dd');
  const pvLabel = h('dd', null, LABEL_TEXT[issue.kind] || '');
  const pvTitle = h('p', { class: 'gh-preview-title' });
  const pvBody = h('p', { class: 'gh-preview-body' });
  const pvHidden = h('p', { class: 'gh-preview-body gh-preview-hidden' });
  const pvHiddenBox = h(
    'details',
    { class: 'filters gh-marker' },
    h('summary', { class: 'filters-summary' }, '기술 정보(앱과 GitHub 글을 짝짓는 숨은 표지)'),
    h('p', { class: 'hint' }, 'GitHub 화면에는 보이지 않는 한 줄입니다. 제보 내용은 들어 있지 않습니다.'),
    pvHidden,
  );
  const pvMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const backBtn = h('button', { type: 'button', class: 'btn' }, '고치기');
  const publishBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'GitHub에 반영' : 'GitHub에 게시');
  const confirmForm = h(
    'form',
    { class: 'form sheet-form', novalidate: true, hidden: true },
    h('dl', { class: 'info gh-info' },
      h('dt', null, '저장소'), pvRepo,
      h('dt', null, '공개 범위'), pvScope,
      pvAuthorTerm, pvAuthor,
      h('dt', null, '라벨'), pvLabel,
      h('dt', null, 'GitHub 상태'), pvState),
    h('div', { class: 'gh-preview', 'aria-label': '게시될 내용' }, h('p', { class: 'field-label' }, '게시될 내용'), pvTitle, pvBody),
    pvHiddenBox,
    notSent.cloneNode(true),
    pvMsg,
    h('div', { class: 'dialog-actions sheet-actions' }, backBtn, publishBtn),
  );

  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet issue-sheet gh-sheet', 'aria-labelledby': titleId },
    h('div', { class: 'sheet-head' }, heading),
    writeForm,
    confirmForm,
  );

  const snapshot = () => JSON.stringify([titleIn.value, summaryIn.value]);
  const initial = snapshot();
  const isDirty = () => snapshot() !== initial;
  const close = openModal(dialog, {
    keepOpen: () => {
      if (saving) return true;
      if (!isDirty()) return false;
      setTimeout(requestClose, 0);
      return true;
    },
  });

  async function requestClose() {
    if (saving || asking) return;
    if (isDirty()) {
      asking = true;
      const ok = await confirmDialog({ title: '쓰던 공개 요약을 버릴까요?', message: 'GitHub에는 아무것도 보내지 않았습니다.', confirmLabel: '버리기', cancelLabel: '계속 쓰기', danger: true });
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

  function showStep(next) {
    step = next;
    writeForm.hidden = step !== 'write';
    confirmForm.hidden = step !== 'confirm';
    heading.textContent = step === 'confirm' ? '게시 전 확인' : existing ? `GitHub #${existing} 공개 요약 변경` : '등록';
    heading.focus();
  }

  function lock(on, label) {
    saving = on;
    for (const el of [titleIn, summaryIn, cancelBtn, nextBtn, backBtn, publishBtn]) el.disabled = on;
    if (label) (step === 'confirm' ? publishBtn : nextBtn).textContent = label;
    if (!on) {
      nextBtn.textContent = '미리보기';
      publishBtn.textContent = existing ? 'GitHub에 반영' : 'GitHub에 게시';
    }
  }

  function check() {
    titleMsg.textContent = '';
    summaryMsg.textContent = '';
    titleIn.removeAttribute('aria-invalid');
    summaryIn.removeAttribute('aria-invalid');
    const title = titleIn.value.trim();
    const summary = summaryIn.value.trim();
    if (!title || title.length > TITLE_MAX) {
      titleMsg.textContent = title ? `공개 제목은 ${TITLE_MAX}자까지입니다.` : '공개 제목을 적어 주세요.';
      titleIn.setAttribute('aria-invalid', 'true');
      titleIn.focus();
      return null;
    }
    if (!summary || summary.length > SUMMARY_MAX) {
      summaryMsg.textContent = summary ? `공개 요약은 ${SUMMARY_MAX}자까지입니다.` : '공개 기술 요약을 적어 주세요.';
      summaryIn.setAttribute('aria-invalid', 'true');
      summaryIn.focus();
      return null;
    }
    return { title: titleIn.value, summary: summaryIn.value };
  }

  writeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    formMsg.textContent = '';
    const input = check();
    if (!input) return;
    lock(true, '미리 만드는 중…');
    try {
      preview = await api.previewIssueGithub(issue.id, input.title, input.summary);
      preview.input = input;
    } catch (err) {
      lock(false);
      formMsg.textContent = err.status === 0 ? '서버에 연결하지 못했습니다. GitHub에는 아무것도 보내지 않았습니다.' : err.message;
      return;
    }
    lock(false);
    const parts = splitMarker(preview.body);
    pvRepo.textContent = preview.repository || repo || '—';
    pvScope.textContent = visibilityText(preview.visibility);
    // 미리보기 응답의 값을 쓴다. 응답에 키가 없으면(옛 서버) 연동 상태의 값, 그것도 없으면 표시하지 않는다.
    const previewAuthor = authorKindOf(preview);
    const authorLine = authorText(previewAuthor !== undefined ? previewAuthor : authorKindOf(integration));
    pvAuthor.textContent = authorLine;
    pvAuthorTerm.hidden = !authorLine;
    pvAuthor.hidden = !authorLine;
    pvState.textContent = remoteStateText(preview.desired_state, preview.desired_state_reason) || desiredFromLocal(issue.status);
    pvTitle.textContent = preview.title || '';
    pvBody.textContent = parts.visible;
    pvHidden.textContent = parts.hidden;
    pvHiddenBox.hidden = !parts.hidden;
    pvMsg.textContent = '';
    showStep('confirm');
  });

  backBtn.addEventListener('click', () => {
    if (saving) return;
    showStep('write');
  });

  confirmForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || !preview) return; // 두 번 눌러 두 번 보내지 않는다
    pvMsg.textContent = '';
    lock(true, existing ? 'GitHub에 반영하는 중…' : 'GitHub에 게시하는 중…');
    let next;
    try {
      next = await api.publishIssueGithub(issue.id, preview.input.title, preview.input.summary, preview.preview_hash);
    } catch (err) {
      lock(false);
      if (err.status === 422) {
        pvMsg.textContent = err.message;
        return;
      }
      if (err.status === 409) {
        // 409는 미리보기 불일치·전송 중·미확인을 모두 뜻한다. 문구 대신 서버의 상태로 가른다.
        let now = null;
        try {
          now = await api.issueGithub(issue.id);
        } catch {
          now = null;
        }
        if (now && now.state !== 'sending' && now.state !== 'unknown') {
          // 미리보기 뒤에 종류·상태·저장소가 바뀌었다. 외부로는 보내지 않았다. 쓴 내용은 그대로 두고 다시 미리 본다.
          formMsg.textContent = `${err.message} 다시 미리 보아 주세요.`;
          showStep('write');
          return;
        }
      }
      // 연결 끊김·시간 초과·외부 실패: 결과를 서버 상태로 확인한다. 같은 요청을 다시 보내지 않는다.
      saving = false;
      close();
      toast(err.status === 0 ? '연결이 끊겨 게시 결과를 모릅니다. 제보 화면에서 상태를 확인해 주세요.' : err.message);
      if (onUncertain) onUncertain();
      return;
    }
    saving = false;
    close();
    if (onPublished) onPublished(next);
    const num = numberOf(next);
    if (next.state === 'published' && num) {
      // 알림의 링크는 같은 창에서 열리므로 바깥 주소를 달지 않는다. GitHub 링크는 카드에 있다.
      toast(existing ? `GitHub #${num}의 공개 요약을 고쳤습니다.` : `GitHub #${num}로 공개했습니다.`);
    } else if (next.state === 'unknown') {
      toast('게시 결과를 확인하지 못했습니다. ‘원격 상태 확인’으로 대조해 주세요.');
    } else if (next.state === 'failed') {
      toast(errorText(next.error_code, authorKindOf(integration)) || 'GitHub 요청이 실패했습니다.');
    }
  });

  showStep('write');
  focusSheetStart(heading, titleIn);
}
