// 버그 제보·요청: 제보 시트, 내 제보 목록(#/issues)과 상세(#/issues/12), 버전 표시.
// 계약: docs/api-contract.md "이슈 (버그 제보·요청)".
// 함께 보내는 정보(context)는 시트에 보여 준 값을 그대로 보낸다. 화면 내용·금액·종목은 넣지 않는다.
// 주소(#…)에 들어 있는 종목 이름·검색어·태그 같은 사용자 값은 '…'로 가린 뒤 보여 주고 보낸다.
// 오프라인이면 보내지 않는다(기기에 저장해 두지 않는다).

import { h, uid } from './dom.js';
import { api } from './api.js';
import { confirmDialog, focusSheetStart, openModal, toast, vibrate } from './components.js';
import { formatDateTime } from './dates.js';
import { assetHash, formatBytes, thumbUrl } from './format.js';
import { icon } from './icons.js';
import { githubCard } from './issues-github.js';
import { answerCard, answerPreview } from './issue-answer.js';

export const ISSUE_KIND_LABEL = { bug: '버그', request: '요청' };
export const ISSUE_STATUS_LABEL = { open: '열림', in_progress: '처리 중', question: '확인 필요', done: '처리됨', wontfix: '안 하기로 함' };
const STATUS_BADGE = { open: 'badge', in_progress: 'badge badge-info', question: 'badge badge-ask', done: 'badge badge-ok', wontfix: 'badge' };

const TITLE_MAX = 120;
const BODY_MAX = 5000;
const ATTACH_MAX = 3;
const ATTACH_BYTES = 5 * 1024 * 1024;
const ATTACH_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const LIST_LIMIT = 200;
const HIDDEN = '…';
const OFFLINE_MSG = '인터넷에 연결되어 있지 않아 보내지 않았습니다. 연결되면 다시 보내 주세요.';

const BODY_GUIDE = {
  bug: '무엇을 했는지 · 무엇이 나왔는지 · 무엇을 기대했는지 적어 주세요.',
  request: '무엇이 있으면 좋을지, 언제 쓰려는지 적어 주세요.',
};
const BODY_PLACEHOLDER = {
  bug: '1. 무엇을 했나요?\n2. 무엇이 나왔나요?\n3. 무엇을 기대했나요?',
  request: '예: 달력에서 한 주씩 넘겨 보고 싶어요.',
};
const TITLE_PLACEHOLDER = {
  bug: '예: 달력에서 다음 달로 넘어가지 않아요',
  request: '예: 종목 화면에서 메모를 같이 보고 싶어요',
};

export function issueHash(id) {
  return `#/issues/${encodeURIComponent(String(id))}`;
}

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

// ---------- 버전 ----------

let versionPromise = null;

/** GET /api/version을 한 번만 읽는다(실패하면 다음에 다시). */
export function getVersion() {
  if (!versionPromise) {
    versionPromise = api.version().catch((err) => {
      versionPromise = null;
      throw err;
    });
  }
  return versionPromise;
}

/** '0.7.0 · 0806c27'. 버전을 모르면 빈 문자열. */
export function versionLabel(v) {
  if (!v || typeof v.version !== 'string' || !v.version) return '';
  return typeof v.commit === 'string' && v.commit ? `${v.version} · ${v.commit}` : v.version;
}

// ---------- 답을 기다리는 제보(확인 필요, F38) ----------
// 홈 알림 카드·제보 단추 배지·새 제보 시트 안내가 같은 값을 쓴다. 옛 서버(question 없음)나 오류면 null.

const questionListeners = new Set();
let questionPromise = null;

/** 확인 필요 제보를 새로 읽는다. → {count, items} 또는 null(조용히 실패). 읽을 때마다 배지 구독자에게 알린다. */
export function loadQuestionIssues() {
  if (questionPromise) return questionPromise;
  questionPromise = api
    .listIssues({ status: 'question', limit: 20 })
    .then((res) => {
      const items = validIssues(res && res.items).filter((item) => item.status === 'question');
      const total = res && Number.isInteger(res.total) ? res.total : items.length;
      return { count: Math.max(total, items.length), items };
    })
    .catch(() => null)
    .then((state) => {
      questionPromise = null;
      for (const fn of questionListeners) {
        try {
          fn(state);
        } catch {
          // 배지를 못 그려도 화면은 그대로 쓴다.
        }
      }
      return state;
    });
  return questionPromise;
}

/** 답을 기다리는 제보 수가 바뀔 때마다 fn(state)를 부른다. */
export function onQuestionIssues(fn) {
  questionListeners.add(fn);
  return () => questionListeners.delete(fn);
}

/** 1건이면 그 제보 상세, 여러 건이면 내 제보 목록. */
export function questionHash(state) {
  return state && state.count === 1 && state.items.length ? issueHash(state.items[0].id) : '#/issues';
}

function shortTitle(text, max = 24) {
  const value = String(text || '').trim().replace(/\s+/g, ' ');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** 홈 맨 위 알림 카드. 확인 필요 제보가 없거나 읽지 못하면 null. */
export function questionCard(state) {
  if (!state || !(state.count > 0)) return null;
  const first = state.items[0];
  const title = first ? shortTitle(first.title) : '';
  const sub = title ? (state.count > 1 ? `‘${title}’ 외 ${state.count - 1}건` : `‘${title}’`) : '';
  const titleId = uid('ask');
  return h(
    'section',
    { class: 'card question-card', 'aria-labelledby': titleId },
    h(
      'div',
      { class: 'question-card-text' },
      h('span', { class: 'issue-ask-icon', 'aria-hidden': 'true' }, icon('report', { size: 22 })),
      h(
        'div',
        null,
        h('h2', { class: 'question-card-title', id: titleId }, `답을 기다리는 제보 ${state.count}건이 있어요`),
        sub ? h('p', { class: 'question-card-sub' }, sub) : null,
      ),
    ),
    h('a', { class: 'btn btn-primary', href: questionHash(state) }, '답하러 가기'),
  );
}

// ---------- 함께 보내는 정보 ----------

// 열거형·날짜 값만 드는 쿼리(그대로 보낸다). 그 밖의 쿼리(q·instrument·tag…)는 값을 가린다.
const SAFE_PARAMS = new Set(['period', 'view', 'scope', 'basis', 'date_basis', 'status', 'kind', 'side', 'date', 'month', 'from', 'to', 'no_instrument', 'no_amount', 'no_pnl', 'sort', 'tab']);
const SAFE_VALUE = /^[A-Za-z0-9_.:-]{1,40}$/;

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function safeArg(name, index, raw) {
  const value = decodeSafe(raw);
  if (value === null) return HIDDEN;
  if (name === 'asset' || name === 'issues') return /^[A-Za-z0-9-]{1,64}$/.test(value) ? value : HIDDEN;
  if (name === 'captures') {
    if (index === 0 && value === 'c') return value;
    if (index === 1 && /^(kind|state|month):[A-Za-z0-9_-]{1,20}$/.test(value)) return value;
    if (index === 1 && value.startsWith('tag:')) return `tag:${HIDDEN}`;
  }
  // 종목 이름처럼 사용자가 정한 값이 들어가는 자리는 가린다.
  return HIDDEN;
}

/** 지금 주소에서 사용자 값(종목·검색어·태그 이름)을 가린 것. */
export function safeRoute(hash = location.hash) {
  const raw = String(hash || '').replace(/^#/, '') || '/home';
  const cut = raw.indexOf('?');
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const query = cut < 0 ? '' : raw.slice(cut + 1);
  const segments = path.split('/').filter(Boolean);
  const name = segments.length && /^[a-z]{1,20}$/.test(segments[0]) ? segments[0] : HIDDEN;
  const parts = [name, ...segments.slice(1).map((seg, i) => safeArg(name, i, seg))];
  const params = [];
  for (const [key, value] of new URLSearchParams(query)) {
    if (!/^[a-z_]{1,20}$/.test(key)) continue;
    params.push(SAFE_PARAMS.has(key) && SAFE_VALUE.test(value) ? `${key}=${value}` : `${key}=${HIDDEN}`);
  }
  return `#/${parts.join('/')}${params.length ? `?${params.join('&')}` : ''}`.slice(0, 300);
}

function effectiveTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'light') return attr;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** 시트를 연 순간의 진단 정보. 허용 키 넷만, 값은 300자 이하 문자열(계약). */
export function collectContext() {
  return {
    route: safeRoute(),
    viewport: `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`,
    user_agent: String(navigator.userAgent || '').slice(0, 300),
    theme: effectiveTheme(),
  };
}

const CONTEXT_LABEL = [
  ['route', '화면 주소'],
  ['viewport', '화면 크기'],
  ['user_agent', '브라우저'],
  ['theme', '테마'],
];

function contextRows(context) {
  const rows = [];
  for (const [key, label] of CONTEXT_LABEL) {
    const value = context && typeof context[key] === 'string' ? context[key] : '';
    if (value) rows.push(h('dt', null, label), h('dd', null, value));
  }
  return rows;
}

// ---------- 제보 버튼 ----------

/** 화면 머리에 붙이는 제보 아이콘 버튼. */
export function reportButton(options = {}) {
  return h(
    'button',
    { type: 'button', class: 'icon-btn report-btn', 'aria-label': '버그 제보·기능 요청', onclick: () => openIssueSheet(options) },
    icon('report'),
  );
}

// ---------- 제보 시트 ----------

/**
 * 새 제보(issue 없음) 또는 고치기 시트.
 * kind·title·body: 처음 값. assetId: 이 캡처에 대한 제보. onSaved(issue): 접수하거나 고쳤을 때.
 */
export function openIssueSheet({ kind = 'bug', title = '', body = '', assetId = null, issue = null, onSaved } = {}) {
  const editing = Boolean(issue && issue.id !== undefined && issue.id !== null);
  let current = editing ? (issue.kind === 'request' ? 'request' : 'bug') : kind === 'request' ? 'request' : 'bug';
  const context = editing ? null : collectContext();
  let sendContext = true;
  let saving = false;
  let asking = false;
  let finished = false; // 접수 결과를 보여 주는 중(다시 보낼 수 없다)
  const files = []; // {file, url}
  const titleId = uid('dlg');

  // 버그 / 요청
  const labelId = uid('lbl');
  const bugBtn = h('button', { type: 'button', class: 'seg-btn' }, '버그');
  const reqBtn = h('button', { type: 'button', class: 'seg-btn' }, '요청');
  const kindGroup = h('div', { class: 'segmented segmented-fill', role: 'group', 'aria-labelledby': labelId }, bugBtn, reqBtn);

  const titleIn = h('input', {
    type: 'text',
    class: 'input',
    id: uid('i'),
    maxlength: TITLE_MAX,
    required: true,
    autocomplete: 'off',
    enterkeyhint: 'next',
    value: editing ? issue.title || '' : title,
  });
  const titleMsg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
  titleIn.setAttribute('aria-describedby', titleMsg.id);
  const bodyIn = h('textarea', { class: 'input issue-body-input', id: uid('i'), rows: 6, maxlength: BODY_MAX, value: editing ? issue.body || '' : body });
  const bodyHint = h('p', { class: 'field-hint', id: uid('hint') });
  bodyIn.setAttribute('aria-describedby', bodyHint.id);

  // 연결한 캡처
  const linked = !editing && assetId
    ? h(
        'div',
        { class: 'linked-asset' },
        h('img', { class: 'linked-thumb', src: thumbUrl({ id: assetId }), alt: '', width: 44, height: 60, decoding: 'async' }),
        h('p', { class: 'hint' }, '이 캡처에 대한 제보로 접수합니다. 어느 칸이 어떻게 틀렸는지 적어 주세요.'),
      )
    : null;

  // 스크린샷 첨부
  const fileIn = h('input', { type: 'file', class: 'visually-hidden', accept: ATTACH_TYPES.join(','), multiple: true });
  const pickText = h('span', null, '스크린샷 붙이기');
  const pickCount = h('span', { class: 'pick-count' });
  const pickLabel = h('label', { class: 'btn att-pick' }, fileIn, icon('image', { size: 20 }), pickText, pickCount);
  const attList = h('ul', { class: 'att-list' });
  const attMsg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const attField = editing
    ? null
    : h(
        'div',
        { class: 'field' },
        h('p', { class: 'field-label' }, '스크린샷 (선택, 3장까지)'),
        attList,
        pickLabel,
        h('p', { class: 'field-hint' }, '휴대폰에서는 사진 보관함에서 고릅니다. JPEG·PNG·WebP, 장당 5MB까지.'),
        attMsg,
      );

  // 함께 보내는 정보
  const ctxToggle = h('button', { type: 'button', class: 'toggle-btn', 'aria-pressed': 'true' }, '함께 보내기');
  const ctxList = h('dl', { class: 'info ctx-list' }, contextRows(context));
  const ctxState = h('span', { class: 'summary-note' });
  const versionNote = h('p', { class: 'hint' }, '앱 버전은 서버가 접수할 때 함께 적습니다.');
  const ctxBox = editing
    ? null
    : h(
        'details',
        { class: 'filters ctx-details' },
        h('summary', { class: 'filters-summary' }, h('span', null, '함께 보내는 정보 ', ctxState)),
        h(
          'div',
          { class: 'ctx-body' },
          h('div', { class: 'toggle-row' }, ctxToggle),
          ctxList,
          versionNote,
          h('p', { class: 'hint' }, '화면 내용·금액·종목은 보내지 않습니다. 주소에 든 종목 이름·검색어는 …로 가립니다.'),
        ),
      );
  if (!editing) {
    getVersion()
      .then((v) => {
        const label = versionLabel(v);
        if (label) versionNote.textContent = `앱 버전(${label})은 서버가 접수할 때 함께 적습니다.`;
      })
      .catch(() => {});
  }

  const offlineNote = h('p', { class: 'notice', role: 'status', hidden: true }, '인터넷에 연결되어 있지 않습니다. 연결되면 다시 보내 주세요.');
  // 답을 기다리는 제보가 있으면 같은 내용을 새로 쓰기 전에 그쪽에 답하도록 안내한다(앱 제보 28·29).
  const askHint = h('div', { class: 'issue-ask-note sheet-ask-note', role: 'note', hidden: true });
  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const sendBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, editing ? '저장' : '보내기');
  const fieldset = h(
    'fieldset',
    { class: 'fieldset' },
    h('div', { class: 'field' }, h('p', { class: 'field-label', id: labelId }, '종류'), kindGroup),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: titleIn.id }, '제목'), titleIn, titleMsg),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: bodyIn.id }, '내용'), bodyIn, bodyHint),
    linked,
    attField,
    ctxBox,
  );
  const form = h(
    'form',
    { class: 'form sheet-form', novalidate: true },
    askHint,
    offlineNote,
    fieldset,
    formMsg,
    h('div', { class: 'dialog-actions sheet-actions' }, cancelBtn, sendBtn),
  );
  const heading = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, editing ? `제보 #${issue.id} 고치기` : '버그 제보·기능 요청');
  const head = h(
    'div',
    { class: 'sheet-head' },
    heading,
    editing
      ? null
      : h(
          'p',
          { class: 'hint' },
          '제보 원문과 스크린샷은 이 서버에 저장됩니다. GitHub에는 제보 화면에서 따로 쓴 공개 요약만 직접 올릴 수 있습니다. 처리 상황은 설정 › 내 제보에서 봅니다.',
        ),
  );
  const dialog = h('dialog', { class: 'dialog dialog-sheet issue-sheet', 'aria-labelledby': titleId }, head, form);

  // ----- 상태 -----

  function syncKind() {
    bugBtn.setAttribute('aria-pressed', String(current === 'bug'));
    reqBtn.setAttribute('aria-pressed', String(current === 'request'));
    titleIn.placeholder = TITLE_PLACEHOLDER[current];
    bodyIn.placeholder = BODY_PLACEHOLDER[current];
    bodyHint.textContent = BODY_GUIDE[current];
  }
  bugBtn.addEventListener('click', () => {
    if (saving) return;
    current = 'bug';
    syncKind();
  });
  reqBtn.addEventListener('click', () => {
    if (saving) return;
    current = 'request';
    syncKind();
  });

  function syncContext() {
    ctxToggle.setAttribute('aria-pressed', String(sendContext));
    ctxList.classList.toggle('is-off', !sendContext);
    ctxState.textContent = sendContext ? '· 보냄' : '· 보내지 않음';
  }
  ctxToggle.addEventListener('click', () => {
    if (saving) return;
    sendContext = !sendContext;
    syncContext();
  });

  function syncOnline() {
    offlineNote.hidden = !isOffline();
  }
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);

  function renderFiles() {
    attList.replaceChildren(
      ...files.map((item, index) => {
        const thumb = h('img', { class: 'att-thumb', src: item.url || '', alt: '', width: 44, height: 44, decoding: 'async' });
        thumb.addEventListener('error', () => thumb.classList.add('is-broken'), { once: true });
        const name = item.file.name || `스크린샷 ${index + 1}`;
        return h(
          'li',
          { class: 'att-item' },
          thumb,
          h('span', { class: 'att-name' }, h('span', { class: 'att-file' }, name), h('span', { class: 'hint' }, formatBytes(item.file.size))),
          h(
            'button',
            {
              type: 'button',
              class: 'icon-btn',
              'aria-label': `${name} 빼기`,
              disabled: saving,
              onclick: () => {
                const [gone] = files.splice(index, 1);
                if (gone && gone.url) URL.revokeObjectURL(gone.url);
                attMsg.textContent = '';
                renderFiles();
              },
            },
            icon('close', { size: 20 }),
          ),
        );
      }),
    );
    pickCount.textContent = files.length ? ` ${files.length}/${ATTACH_MAX}` : '';
    const full = files.length >= ATTACH_MAX;
    fileIn.disabled = full || saving;
    pickLabel.classList.toggle('is-disabled', full || saving);
    pickText.textContent = full ? '3장을 모두 붙였습니다' : '스크린샷 붙이기';
  }

  fileIn.addEventListener('change', () => {
    const chosen = Array.from(fileIn.files || []);
    fileIn.value = '';
    const problems = [];
    for (const file of chosen) {
      const name = file.name || '이름 없는 파일';
      if (files.length >= ATTACH_MAX) {
        problems.push(`스크린샷은 ${ATTACH_MAX}장까지 붙일 수 있어 나머지는 넣지 않았습니다.`);
        break;
      }
      // 형식·크기는 서버가 최종 판단한다. 여기서는 분명히 안 되는 것만 미리 알린다.
      if (file.type && !ATTACH_TYPES.includes(file.type)) {
        problems.push(`‘${name}’은(는) JPEG·PNG·WebP 이미지가 아니어서 넣지 않았습니다.`);
        continue;
      }
      if (file.size > ATTACH_BYTES) {
        problems.push(`‘${name}’은(는) 5MB를 넘어 넣지 않았습니다.`);
        continue;
      }
      let url = null;
      try {
        url = URL.createObjectURL(file);
      } catch {
        url = null;
      }
      files.push({ file, url });
    }
    attMsg.textContent = problems.join(' ');
    renderFiles();
  });

  function setBusy(busy, label) {
    fieldset.disabled = busy;
    sendBtn.disabled = busy;
    cancelBtn.disabled = busy;
    sendBtn.textContent = busy && label ? label : editing ? '저장' : '보내기';
    renderFiles();
  }

  // ----- 열고 닫기 -----

  const snapshot = () => JSON.stringify([current, titleIn.value, bodyIn.value, files.length]);
  let initial = null;
  const isDirty = () => !finished && initial !== null && snapshot() !== initial;
  const close = openModal(dialog, {
    onClose: () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
      for (const item of files) if (item.url) URL.revokeObjectURL(item.url);
    },
    keepOpen: () => {
      if (saving || !isDirty()) return false;
      setTimeout(requestClose, 0);
      return true;
    },
  });
  initial = snapshot();

  if (!editing) {
    loadQuestionIssues().then((state) => {
      if (!state || !(state.count > 0) || finished || !dialog.isConnected) return;
      const target = questionHash(state);
      const link = h('a', { href: target }, state.count === 1 ? '그 제보에 답하기' : `답을 기다리는 제보 ${state.count}건 보기`);
      link.addEventListener('click', async (event) => {
        event.preventDefault();
        if (saving) return;
        if (isDirty() && !(await askDiscard())) return;
        close();
        location.hash = target;
      });
      askHint.replaceChildren(
        h('span', { class: 'issue-ask-icon', 'aria-hidden': 'true' }, icon('report', { size: 18 })),
        h('span', null, '먼저 답을 기다리는 제보가 있어요. 같은 내용이면 새로 쓰지 말고 거기에 답해 주세요. ', link),
      );
      askHint.hidden = false;
    });
  }

  async function askDiscard() {
    if (asking) return false;
    asking = true;
    const ok = await confirmDialog({
      title: '쓰던 제보를 버릴까요?',
      message: '보내지 않은 내용과 붙인 스크린샷이 사라집니다.',
      confirmLabel: '버리기',
      cancelLabel: '계속 쓰기',
      danger: true,
    });
    asking = false;
    return ok;
  }

  async function requestClose() {
    if (saving) return;
    if (isDirty() && !(await askDiscard())) return;
    close();
  }
  cancelBtn.addEventListener('click', requestClose);
  dialog.addEventListener('cancel', (event) => {
    if (!event.cancelable) return;
    event.preventDefault();
    if (finished) close();
    else requestClose();
  });
  titleIn.addEventListener('input', () => {
    titleMsg.textContent = '';
    titleIn.removeAttribute('aria-invalid');
    formMsg.textContent = '';
  });
  bodyIn.addEventListener('input', () => {
    formMsg.textContent = '';
  });

  /** 접수는 됐지만 스크린샷 일부를 못 올렸을 때: 시트를 결과 화면으로 바꾼다(다시 보내 이슈가 두 번 생기지 않게). */
  function showResult(saved, failures) {
    finished = true;
    const viewLink = h('a', { class: 'btn btn-primary', href: issueHash(saved.id) }, '제보 보기');
    const doneBtn = h('button', { type: 'button', class: 'btn' }, '닫기');
    viewLink.addEventListener('click', () => close());
    doneBtn.addEventListener('click', () => close());
    heading.textContent = `#${saved.id}로 접수했습니다`;
    head.replaceChildren(heading);
    form.replaceWith(
      h(
        'div',
        { class: 'sheet-form issue-result' },
        h('p', { class: 'notice' }, `스크린샷 ${failures.length}장은 올리지 못했습니다. 제보는 그대로 접수되어 있습니다.`),
        h(
          'ul',
          { class: 'result-list' },
          failures.map((f) => h('li', null, h('span', { class: 'att-file' }, f.name), h('span', { class: 'hint' }, f.message))),
        ),
        h('p', { class: 'hint' }, '제보 화면에서 스크린샷을 다시 붙일 수 있습니다.'),
        h('div', { class: 'dialog-actions sheet-actions' }, doneBtn, viewLink),
      ),
    );
    heading.focus();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || finished) return; // 중복 누름으로 이슈가 두 번 생기지 않게
    formMsg.textContent = '';
    const titleValue = titleIn.value.trim();
    if (!titleValue) {
      titleMsg.textContent = '제목을 적어 주세요.';
      titleIn.setAttribute('aria-invalid', 'true');
      titleIn.focus();
      return;
    }
    if (isOffline()) {
      syncOnline();
      formMsg.textContent = OFFLINE_MSG;
      return;
    }
    saving = true;
    setBusy(true, editing ? '저장하는 중…' : '보내는 중…');
    let saved;
    try {
      if (editing) {
        const patch = {};
        if (current !== issue.kind) patch.kind = current;
        if (titleValue !== issue.title) patch.title = titleValue;
        if (bodyIn.value !== (issue.body || '')) patch.body = bodyIn.value;
        if (!Object.keys(patch).length) {
          saving = false;
          setBusy(false);
          formMsg.textContent = '바뀐 내용이 없습니다.';
          return;
        }
        saved = await api.patchIssue(issue.id, patch);
      } else {
        const payload = { kind: current, title: titleValue, body: bodyIn.value, asset_id: assetId || null };
        if (sendContext) payload.context = context; // 끄면 context를 아예 보내지 않는다
        saved = await api.createIssue(payload);
      }
    } catch (err) {
      saving = false;
      vibrate([15, 60, 15]);
      setBusy(false);
      if (err.status === 0) formMsg.textContent = OFFLINE_MSG;
      else if (err.status === 401) formMsg.textContent = '로그인이 끊겨 보내지 못했습니다. 쓴 내용은 그대로 있으니 다시 누르세요.';
      else formMsg.textContent = err.message;
      return;
    }
    if (editing) {
      close();
      toast('제보를 고쳤습니다.', { tone: 'success' });
      if (onSaved) onSaved(saved);
      return;
    }
    // 이슈를 먼저 만들고 스크린샷을 한 장씩 올린다. 실패해도 이슈는 남는다.
    const failures = [];
    for (let i = 0; i < files.length; i += 1) {
      const { file } = files[i];
      sendBtn.textContent = `스크린샷 올리는 중 ${i + 1}/${files.length}…`;
      try {
        saved = await api.addIssueAttachment(saved.id, file);
      } catch (err) {
        failures.push({
          name: file.name || `스크린샷 ${i + 1}`,
          message: err.status === 0 ? '연결이 끊겨 올리지 못했습니다.' : err.message,
        });
      }
    }
    saving = false;
    if (onSaved) onSaved(saved);
    if (!failures.length) {
      close();
      toast(`#${saved.id}로 접수했습니다.`, { tone: 'success', action: { label: '보기', href: issueHash(saved.id) } });
      return;
    }
    vibrate([15, 60, 15]);
    showResult(saved, failures);
  });

  syncKind();
  syncContext();
  syncOnline();
  renderFiles();
  // 열 때 초점: 마우스·키보드 기기는 제목 칸, 휴대폰은 시트 제목(자판이 갑자기 시트를 덮지 않게).
  focusSheetStart(heading, titleIn);
  return close;
}

// ---------- 내 제보 ----------

function statusBadge(status) {
  return h('span', { class: STATUS_BADGE[status] || 'badge' }, ISSUE_STATUS_LABEL[status] || status || '');
}

function kindBadge(kind) {
  return h('span', { class: kind === 'request' ? 'badge badge-info' : 'badge badge-warn' }, ISSUE_KIND_LABEL[kind] || kind || '');
}

function dateOf(iso) {
  const text = formatDateTime(iso);
  return text ? text.slice(0, 10) : '';
}

function issueRow(issue) {
  const sub = [`#${issue.id}`, ISSUE_KIND_LABEL[issue.kind] || '', dateOf(issue.created_at)].filter(Boolean).join(' · ');
  const shots = Array.isArray(issue.attachments) && issue.attachments.length ? ` · 스크린샷 ${issue.attachments.length}장` : '';
  // 상태를 쉬운 말로(F36): 처리된 제보는 답변 첫 줄, 처리 중은 "고치고 있어요". 열림은 번호·종류·날짜만.
  // 확인 필요(F38)는 되물은 말 첫 줄을 보여 준다.
  const closed = issue.status === 'done' || issue.status === 'wontfix';
  const asking = issue.status === 'question';
  const said = closed
    ? answerPreview(issue.resolution)
    : asking
      ? answerPreview(issue.resolution) || '확인이 필요해요'
      : issue.status === 'in_progress'
        ? '고치고 있어요'
        : '';
  return h(
    'a',
    { class: `row-link issue-row${asking ? ' is-asking' : ''}`, href: issueHash(issue.id) },
    h(
      'span',
      { class: 'row-main' },
      h('span', { class: 'row-title' }, issue.title || '(제목 없음)'),
      said ? h('span', { class: 'row-sub issue-said' }, said) : null,
      h('span', { class: `row-sub${said ? ' issue-meta' : ''}` }, sub + shots),
    ),
    h('span', { class: 'row-end' }, statusBadge(issue.status)),
  );
}

function subHead(title, onBack, ...actions) {
  return h(
    'header',
    { class: 'view-head is-sub' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: onBack }, icon('back')),
    h('h1', { class: 'view-title' }, title),
    actions.length ? h('div', { class: 'head-actions' }, ...actions) : null,
  );
}

function validIssues(list) {
  return (Array.isArray(list) ? list : []).filter((item) => item && Number.isInteger(item.id));
}

/** #/issues(열림), #/issues?tab=closed(처리됨), #/issues/12(상세). */
export async function renderIssues(container, route, ctx) {
  if (route.args[0]) {
    await renderIssueDetail(container, route.args[0], ctx);
    return;
  }
  const tab = route.params.get('tab') === 'closed' ? 'closed' : 'open';
  const newBtn = h('button', { type: 'button', class: 'btn btn-small btn-primary' }, icon('plus', { size: 18 }), '새 제보');
  newBtn.addEventListener('click', () => openIssueSheet({ onSaved: () => ctx.reload() }));
  const openLink = h('a', { class: 'seg-btn', href: '#/issues', 'aria-current': tab === 'open' ? 'true' : null }, '열림');
  const closedLink = h('a', { class: 'seg-btn', href: '#/issues?tab=closed', 'aria-current': tab === 'closed' ? 'true' : null }, '처리됨');
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const body = h('div', { class: 'issues-body' });
  container.replaceChildren(
    h(
      'section',
      { class: 'view issues' },
      subHead('내 제보', () => ctx.back('#/settings'), newBtn),
      h('nav', { class: 'segmented segmented-fill seg-2', 'aria-label': '제보 상태' }, openLink, closedLink),
      status,
      body,
    ),
  );

  let items = [];
  let counts = null;
  let total = 0;
  try {
    if (tab === 'open') {
      // active(open+in_progress)에는 확인 필요(F38)가 없다. 따로 읽어 맨 위에 둔다(답을 기다리는 제보).
      const [res, asked] = await Promise.all([
        api.listIssues({ status: 'active', limit: LIST_LIMIT }),
        api.listIssues({ status: 'question', limit: LIST_LIMIT }),
      ]);
      items = [...validIssues(asked.items), ...validIssues(res.items)];
      counts = res.counts;
      total = (typeof res.total === 'number' ? res.total : 0) + (typeof asked.total === 'number' ? asked.total : 0);
    } else {
      // 계약에 '처리됨 전체'(done+wontfix) 필터가 없어 둘을 따로 읽어 합친다(최신순 = id 큰 순).
      const [done, wont] = await Promise.all([
        api.listIssues({ status: 'done', limit: LIST_LIMIT }),
        api.listIssues({ status: 'wontfix', limit: LIST_LIMIT }),
      ]);
      items = [...validIssues(done.items), ...validIssues(wont.items)].sort((a, b) => b.id - a.id);
      counts = done.counts;
      total = (typeof done.total === 'number' ? done.total : 0) + (typeof wont.total === 'number' ? wont.total : 0);
    }
  } catch (err) {
    status.textContent = `제보를 불러오지 못했습니다. ${err.message}`;
    body.replaceChildren(h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'));
    return;
  }
  if (!status.isConnected) return;
  status.textContent = '';
  const n = (key) => (counts && Number.isInteger(counts[key]) ? counts[key] : null);
  const openCount = n('open') !== null && n('in_progress') !== null ? n('open') + n('in_progress') + (n('question') || 0) : null;
  const closedCount = n('done') !== null && n('wontfix') !== null ? n('done') + n('wontfix') : null;
  if (openCount !== null) openLink.append(h('span', { class: 'chip-count seg-count' }, String(openCount)));
  if (closedCount !== null) closedLink.append(h('span', { class: 'chip-count seg-count' }, String(closedCount)));

  if (!items.length) {
    const actions = tab === 'open' ? h('div', { class: 'empty-actions' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: () => newBtn.click() }, '제보하기')) : null;
    body.replaceChildren(
      h(
        'div',
        { class: 'empty' },
        h('span', { class: 'empty-icon' }, icon('report')),
        h('p', { class: 'empty-title' }, tab === 'open' ? '열린 제보가 없습니다' : '처리된 제보가 없습니다'),
        h('p', null, tab === 'open' ? '쓰다가 이상한 것을 보면 화면 위의 말풍선 단추로 알려 주세요.' : '처리가 끝난 제보가 여기에 모입니다.'),
        actions,
      ),
    );
    return;
  }
  // replaceChildren에 null을 넘기면 "null" 글자가 들어가므로 있는 것만 넘긴다.
  const nodes = [];
  const asking = items.filter((item) => item.status === 'question').length;
  if (tab === 'open' && asking) {
    nodes.push(
      h(
        'p',
        { class: 'issue-ask-note', role: 'note' },
        h('span', { class: 'issue-ask-icon', 'aria-hidden': 'true' }, icon('report', { size: 18 })),
        `확인이 필요한 제보가 ${asking}건 있어요. 열어서 답을 남겨 주세요.`,
      ),
    );
  }
  nodes.push(h('div', { class: 'card list-card' }, h('div', { class: 'row-list' }, items.map(issueRow))));
  if (total > items.length) nodes.push(h('p', { class: 'hint' }, `최근 ${items.length}건만 보입니다.`));
  body.replaceChildren(...nodes);
}

// ---------- 상세 ----------

async function renderIssueDetail(container, rawId, ctx) {
  const titleEl = h('h1', { class: 'view-title' }, `#${rawId}`);
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const body = h('div', { class: 'issue-detail' });
  container.replaceChildren(
    h(
      'section',
      { class: 'view issue' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/issues') }, icon('back')),
        titleEl,
      ),
      status,
      body,
    ),
  );
  if (!/^\d{1,12}$/.test(rawId)) {
    status.textContent = '제보를 찾을 수 없습니다.';
    return;
  }
  let issue;
  try {
    issue = await api.getIssue(rawId);
  } catch (err) {
    status.textContent = err.status === 404 ? '제보를 찾을 수 없습니다. 지워졌을 수 있습니다.' : err.message;
    if (err.status !== 404) body.replaceChildren(h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'));
    return;
  }
  if (!status.isConnected) return;
  status.textContent = '';
  let busy = false;
  const actionMsg = h('p', { class: 'form-msg', role: 'status' });
  const shotMsg = h('p', { class: 'form-msg', role: 'status' });
  // GitHub 공개 카드(F16). 한 번 만들어 다시 그릴 때도 같은 것을 쓴다. 전송 중이면 지우기를 잠근다.
  let painted = false;
  const gh = githubCard(issue, { onBusyChange: () => { if (painted && body.isConnected) paint(); } });

  function say(el, text, isError = false) {
    el.textContent = text;
    el.classList.toggle('is-error', Boolean(text) && isError);
  }

  function paint() {
    titleEl.textContent = `#${issue.id}`;
    const closed = issue.status === 'done' || issue.status === 'wontfix';
    const editBtn = h('button', { type: 'button', class: 'btn', disabled: busy }, icon('edit', { size: 20 }), '고치기');
    const reopenBtn = closed ? h('button', { type: 'button', class: 'btn', disabled: busy }, icon('refresh', { size: 20 }), '다시 열기') : null;
    const sending = gh.isSending();
    const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger', disabled: busy || sending }, icon('trash', { size: 20 }), '지우기');
    editBtn.addEventListener('click', () =>
      openIssueSheet({
        issue,
        onSaved: (saved) => {
          issue = saved;
          paint();
          gh.setIssue(saved); // 종류가 바뀌면 GitHub와 다른지(needs_sync) 다시 읽는다
        },
      }),
    );
    if (reopenBtn) reopenBtn.addEventListener('click', reopen);
    deleteBtn.addEventListener('click', remove);

    const times = [
      dateTime('접수', issue.created_at),
      issue.updated_at && issue.updated_at !== issue.created_at ? dateTime('고침', issue.updated_at) : null,
      dateTime('처리', issue.closed_at),
    ].filter(Boolean);

    const main = h(
      'section',
      { class: 'card detail-panel', 'aria-label': '제보 내용' },
      h('div', { class: 'badge-row' }, kindBadge(issue.kind), statusBadge(issue.status)),
      h('h2', { class: 'issue-title' }, issue.title || '(제목 없음)'),
      issue.body ? h('p', { class: 'issue-text' }, issue.body) : h('p', { class: 'hint' }, '내용 없이 제목만 보냈습니다.'),
      times.length ? h('p', { class: 'hint' }, times.join(' · ')) : null,
      issue.asset_id
        ? h('a', { class: 'btn btn-small issue-asset', href: assetHash(issue.asset_id) }, icon('image', { size: 18 }), '연결한 캡처 보기')
        : null,
      h('div', { class: 'detail-actions' }, editBtn, reopenBtn, deleteBtn),
      actionMsg,
    );

    // 답변(F36): 상태 한 줄과 쉬운 글. 고친 버전은 상태 줄에 붙인다.
    const result = answerCard(issue);
    const reply = issue.status === 'question' ? replyCard() : null;

    // 함께 보낸 정보는 기술 정보라 접어 둔다(F36).
    const ctxRows = contextRows(issue.context);
    const appVersion = versionLabel({ version: issue.app_version, commit: issue.app_commit });
    const sent = h(
      'details',
      { class: 'card detail-panel sent-panel' },
      h('summary', { class: 'sent-summary' }, '함께 보낸 정보(기술 정보)'),
      ctxRows.length || appVersion
        ? h('dl', { class: 'info ctx-list' }, ctxRows, appVersion ? [h('dt', null, '앱 버전'), h('dd', null, appVersion)] : null)
        : null,
      ctxRows.length ? null : h('p', { class: 'hint' }, '화면 정보는 보내지 않았습니다.'),
    );

    // 순서(F36): 제보 내용 → 답변 → (확인 필요면 답하기, F38) → 스크린샷 → GitHub → 함께 보낸 정보.
    body.replaceChildren(...[main, result, reply, shotsCard(), gh.el, sent].filter(Boolean));
    painted = true;
  }

  // 답하기(F38): 쓰던 글은 다시 그려도 남긴다.
  let draft = '';
  const replyMsg = h('p', { class: 'form-msg', role: 'status' });

  function replyCard() {
    const input = h('textarea', { class: 'input issue-reply-input', id: uid('r'), rows: 4, maxlength: BODY_MAX, disabled: busy, value: draft });
    input.addEventListener('input', () => {
      draft = input.value;
      if (replyMsg.classList.contains('is-error')) say(replyMsg, '');
    });
    const sendBtn = h('button', { type: 'submit', class: 'btn btn-primary', disabled: busy }, '답 보내기');
    const form = h(
      'form',
      { class: 'card detail-panel issue-reply', 'aria-label': '답하기', novalidate: true },
      h('h2', { class: 'section-title' }, h('label', { for: input.id }, '답하기')),
      h('p', { class: 'hint' }, '보내면 제보 내용 아래에 답이 붙고, 다시 확인해 드려요.'),
      input,
      h('div', { class: 'detail-actions' }, sendBtn),
      replyMsg,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      sendReply();
    });
    return form;
  }

  function today() {
    const d = new Date();
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  async function sendReply() {
    if (busy) return;
    const text = draft.trim();
    if (!text) {
      say(replyMsg, '답을 적어 주세요.', true);
      return;
    }
    if (isOffline()) {
      say(replyMsg, OFFLINE_MSG, true);
      return;
    }
    const next = `${issue.body || ''}\n\n— 답변 (${today()})\n${text}`;
    // 서버는 글자(코드 포인트) 수로 센다.
    const over = Array.from(next).length - BODY_MAX;
    if (over > 0) {
      say(replyMsg, `내용은 답까지 합쳐 ${BODY_MAX}자까지 보낼 수 있어요. ${over}자 줄여 주세요.`, true);
      return;
    }
    busy = true;
    say(replyMsg, '보내는 중…');
    paint();
    try {
      issue = await api.patchIssue(issue.id, { body: next, status: 'open' });
      draft = '';
      busy = false;
      paint();
      gh.setIssue(issue);
      say(replyMsg, '');
      say(actionMsg, '답을 보냈어요. 확인한 뒤 다시 알려 드릴게요.');
      loadQuestionIssues();
    } catch (err) {
      busy = false;
      paint();
      say(replyMsg, err.status === 0 ? '연결이 끊겨 보내지 못했습니다. 다시 보내 주세요.' : err.message, true);
    }
  }

  function dateTime(label, iso) {
    const text = formatDateTime(iso);
    return text ? `${label} ${text}` : null;
  }

  function shotsCard() {
    const list = Array.isArray(issue.attachments) ? issue.attachments.filter((a) => a && typeof a.id === 'string') : [];
    const grid = h(
      'ul',
      { class: 'issue-shots' },
      list.map((att, index) => {
        const url = typeof att.url === 'string' && att.url.startsWith('/api/') ? att.url : `/api/issues/${issue.id}/attachments/${encodeURIComponent(att.id)}`;
        const known = Number(att.width) > 0 && Number(att.height) > 0;
        const img = h('img', {
          class: 'shot-img',
          src: url,
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          width: known ? att.width : null,
          height: known ? att.height : null,
        });
        img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
        return h(
          'li',
          { class: 'shot' },
          h('a', { class: 'shot-link', href: url, target: '_blank', rel: 'noopener', 'aria-label': `스크린샷 ${index + 1} 크게 보기` }, img),
          h(
            'button',
            { type: 'button', class: 'icon-btn shot-del', 'aria-label': `스크린샷 ${index + 1} 지우기`, disabled: busy, onclick: () => removeShot(att) },
            icon('trash', { size: 20 }),
          ),
        );
      }),
    );
    const fileIn = h('input', { type: 'file', class: 'visually-hidden', accept: ATTACH_TYPES.join(','), multiple: true, disabled: busy || list.length >= ATTACH_MAX });
    fileIn.addEventListener('change', () => addShots(Array.from(fileIn.files || [])));
    const pick =
      list.length >= ATTACH_MAX
        ? h('p', { class: 'hint' }, `스크린샷은 ${ATTACH_MAX}장까지 붙일 수 있습니다.`)
        : h('label', { class: `btn att-pick${busy ? ' is-disabled' : ''}` }, fileIn, icon('image', { size: 20 }), '스크린샷 붙이기');
    return h(
      'section',
      { class: 'card detail-panel', 'aria-label': '스크린샷' },
      h('h2', { class: 'section-title' }, `스크린샷 ${list.length}/${ATTACH_MAX}`),
      list.length ? grid : h('p', { class: 'hint' }, '붙인 스크린샷이 없습니다.'),
      pick,
      shotMsg,
    );
  }

  async function addShots(chosen) {
    if (busy || !chosen.length) return;
    if (isOffline()) {
      say(shotMsg, OFFLINE_MSG, true);
      return;
    }
    busy = true;
    say(shotMsg, '올리는 중…');
    paint();
    const problems = [];
    for (const file of chosen) {
      const name = file.name || '이름 없는 파일';
      try {
        issue = await api.addIssueAttachment(issue.id, file);
      } catch (err) {
        problems.push(`‘${name}’: ${err.status === 0 ? '연결이 끊겨 올리지 못했습니다.' : err.message}`);
        if (err.status === 422) break; // 3장이 찼다
      }
    }
    busy = false;
    paint();
    say(shotMsg, problems.length ? problems.join(' ') : '스크린샷을 붙였습니다.', problems.length > 0);
  }

  async function removeShot(att) {
    if (busy) return;
    const ok = await confirmDialog({ title: '이 스크린샷을 지울까요?', message: '지우면 되돌릴 수 없습니다.', confirmLabel: '지우기', danger: true });
    if (!ok || busy) return;
    busy = true;
    paint();
    try {
      issue = await api.deleteIssueAttachment(issue.id, att.id);
      busy = false;
      paint();
      say(shotMsg, '스크린샷을 지웠습니다.');
    } catch (err) {
      busy = false;
      paint();
      say(shotMsg, err.message, true);
    }
  }

  async function reopen() {
    if (busy) return;
    busy = true;
    paint();
    try {
      issue = await api.patchIssue(issue.id, { status: 'open' });
      busy = false;
      paint();
      gh.setIssue(issue);
      say(actionMsg, '다시 열었습니다.');
    } catch (err) {
      busy = false;
      paint();
      say(actionMsg, err.message, true);
    }
  }

  async function remove() {
    if (busy) return;
    if (gh.isSending()) {
      say(actionMsg, 'GitHub에 보내는 중이라 지금은 지울 수 없습니다. 끝난 뒤 다시 시도해 주세요.', true);
      return;
    }
    // 일반 제보는 기존 문구 그대로. GitHub에 연결됐거나 미확인이면 GitHub 글이 남는다고 덧붙인다(계약 F16).
    const note = gh.deleteNote();
    const ok = await confirmDialog({
      title: `제보 #${issue.id}를 지울까요?`,
      message: note ? `붙인 스크린샷도 함께 지워지고 되돌릴 수 없습니다. ${note}` : '붙인 스크린샷도 함께 지워지고 되돌릴 수 없습니다.',
      confirmLabel: '지우기',
      danger: true,
    });
    if (!ok || busy || gh.isSending()) return;
    busy = true;
    paint();
    try {
      await api.deleteIssue(issue.id);
      gh.dispose();
      toast(`제보 #${issue.id}를 지웠습니다.`);
      ctx.back('#/issues');
    } catch (err) {
      busy = false;
      paint();
      say(actionMsg, err.message, true);
      // 409: 그사이 GitHub 전송이 시작됐다. 상태를 다시 읽어 지우기를 잠근다.
      if (err.status === 409) gh.setIssue(issue);
    }
  }

  paint();
}
