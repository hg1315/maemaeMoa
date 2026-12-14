// 서버 호출. 계약: docs/api-contract.md
// 오류 본문은 {"detail": "한국어 문장"} 하나다. 그 문장을 그대로 보여 주고, 없을 때만 아래 기본 문구를 쓴다.

export class ApiError extends Error {
  constructor(status, message, field = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status; // 0: 연결 실패, -1: 사용자가 취소
    this.field = field; // 거래 검증 오류(422)의 문제 필드 이름. 없으면 null.
  }
}

function fieldOf(body) {
  return body && typeof body.field === 'string' && body.field ? body.field : null;
}

const NETWORK_MESSAGE = '서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.';

const FALLBACK = {
  401: '로그인이 필요합니다.',
  403: '허용되지 않은 요청입니다.',
  404: '찾을 수 없습니다.',
  409: '이미 설정되어 있습니다.',
  413: '파일이 너무 큽니다.',
  415: '지원하지 않는 이미지 형식입니다.',
  422: '입력값을 확인하세요.',
  429: '로그인 시도가 너무 많습니다. 잠시 뒤 다시 시도하세요.',
};

function messageFor(status, body) {
  if (body && typeof body.detail === 'string' && body.detail.trim()) return body.detail;
  return FALLBACK[status] || `요청을 처리하지 못했습니다. (오류 ${status})`;
}

let unauthorizedHandler = null;

/** 로그인이 필요한 요청이 401을 받으면 부른다(로그인 화면으로 돌아가기 위한 훅). */
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

function notifyUnauthorized() {
  if (unauthorizedHandler) unauthorizedHandler();
}

let serverMovedHandler = null;

/** 쓰기가 409 server_moved(계약 F37)를 받으면 fn(move_to, detail)을 부른다(서버 옮기기 시트를 열기 위한 훅). */
export function setServerMovedHandler(fn) {
  serverMovedHandler = fn;
}

/** 409 server_moved면 훅을 부르고 오류에 code를 단다. */
function noteServerMoved(status, body, error) {
  if (status !== 409 || !body || body.code !== 'server_moved') return;
  error.code = 'server_moved';
  if (serverMovedHandler) serverMovedHandler(typeof body.move_to === 'string' ? body.move_to : null, error.message);
}

function withQuery(path, query) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

async function request(method, path, { query, body, session = true } = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(withQuery(path, query), init);
  } catch {
    throw new ApiError(0, NETWORK_MESSAGE);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 401 && session) notifyUnauthorized();
    const error = new ApiError(response.status, messageFor(response.status, data), fieldOf(data));
    const retry = Number.parseInt(response.headers.get('Retry-After') || '', 10);
    if (Number.isFinite(retry) && retry > 0) error.retryAfter = retry; // 초
    noteServerMoved(response.status, data, error);
    throw error;
  }
  if (data === null || typeof data !== 'object') {
    throw new ApiError(response.status, '서버 응답을 읽지 못했습니다.');
  }
  return data;
}

function assetPath(id) {
  return `/api/assets/${encodeURIComponent(String(id))}`;
}

export const api = {
  authStatus: () => request('GET', '/api/auth/status', { session: false }),
  // 첫 계정 보호: 다른 기기에서 처음 설정할 때는 서버 로그의 설정 코드(숫자 8자리)가 필요하다(틀리면 403).
  setup: (username, password, setupCode = null) =>
    request('POST', '/api/auth/setup', {
      body: setupCode ? { username, password, setup_code: setupCode } : { username, password },
      session: false,
    }),
  login: (username, password) =>
    request('POST', '/api/auth/login', { body: { username, password }, session: false }),
  logout: () => request('POST', '/api/auth/logout', { session: false }),

  listAssets: (query) => request('GET', '/api/assets', { query }),
  getAsset: (id) => request('GET', assetPath(id)),
  patchAsset: (id, patch) => request('PATCH', assetPath(id), { body: patch }),
  deleteAsset: (id) => request('DELETE', assetPath(id)),

  instruments: () => request('GET', '/api/instruments'),
  tags: () => request('GET', '/api/tags'),
  calendar: (month, basis) =>
    request('GET', '/api/calendar', { query: { month, date_basis: basis } }),
  calendarMonths: (year, basis = 'record') =>
    request('GET', '/api/calendar/months', { query: { year, date_basis: basis } }),
  calendarOverview: (unit, year) =>
    request('GET', '/api/calendar/overview', { query: { unit, ...(unit === 'month' ? { year } : {}) } }),
  stats: () => request('GET', '/api/stats'),

  // 캡처 보관함과 모음(계약 "캡처 보관함과 모음")
  collections: () => request('GET', '/api/collections'),
  bulkAssets: (body) => request('POST', '/api/assets/bulk', { body }),
  renameCollection: (from, to) => request('POST', '/api/collections/rename', { body: { from, to } }),
  deleteCollection: (name) => request('POST', '/api/collections/delete', { body: { name } }),

  analysisStatus: () => request('GET', '/api/analysis/status'),
  analyze: (id) => request('POST', `${assetPath(id)}/analyze`),
  /** 인식 안 된 캡처(skipped·failed)를 한꺼번에 대기열로. → {queued} */
  runAnalysis: (target = 'unrecognized') => request('POST', '/api/analysis/run', { body: { target } }),

  // 거래와 대시보드
  dashboard: (query) => request('GET', '/api/dashboard', { query }),
  instrumentsMap: (query) => request('GET', '/api/instruments/map', { query }),
  listTrades: (query) => request('GET', '/api/trades', { query }),
  createTrade: (body) => request('POST', '/api/trades', { body }),
  patchTrade: (id, patch) => request('PATCH', `/api/trades/${encodeURIComponent(String(id))}`, { body: patch }),
  deleteTrade: (id) => request('DELETE', `/api/trades/${encodeURIComponent(String(id))}`),
  confirmTrades: (body) => request('POST', '/api/trades/confirm', { body }),
  // 같은 거래를 두 번 세지 않기: id의 근거를 into에 합치고 id를 지운다 → 남는 거래 / 둘 다 맞는 거래로 둔다.
  mergeTrade: (id, into) => request('POST', `/api/trades/${encodeURIComponent(String(id))}/merge`, { body: { into } }),
  keepBothTrades: (id) => request('POST', `/api/trades/${encodeURIComponent(String(id))}/keep-both`),

  // 배당금(계약 F24). 거래와 따로 저장하고 손익 합계에 섞지 않는다.
  listDividends: (query) => request('GET', '/api/dividends', { query }),
  dividendSummary: (query) => request('GET', '/api/dividends/summary', { query }),
  createDividend: (body) => request('POST', '/api/dividends', { body }),
  patchDividend: (id, patch) => request('PATCH', `/api/dividends/${encodeURIComponent(String(id))}`, { body: patch }),
  deleteDividend: (id) => request('DELETE', `/api/dividends/${encodeURIComponent(String(id))}`),
  listJournal: (query) => request('GET', '/api/market-journal', { query }),
  journalYears: () => request('GET', '/api/market-journal/years'),
  getJournal: (date) => request('GET', `/api/market-journal/${encodeURIComponent(String(date))}`),
  putJournal: (date, body) => request('PUT', `/api/market-journal/${encodeURIComponent(String(date))}`, { body }),
  deleteJournal: (date) => request('DELETE', `/api/market-journal/${encodeURIComponent(String(date))}`),
  journalSuggest: (assetId) => request('GET', '/api/market-journal/suggest', { query: { asset_id: assetId } }),
  // 월별 투자수익(0.23.0, 앱 제보 44)
  listMonthly: (query) => request('GET', '/api/monthly-profit', { query }),
  getMonthly: (month) => request('GET', `/api/monthly-profit/${encodeURIComponent(String(month))}`),
  putMonthly: (month, body) => request('PUT', `/api/monthly-profit/${encodeURIComponent(String(month))}`, { body }),
  deleteMonthly: (month) => request('DELETE', `/api/monthly-profit/${encodeURIComponent(String(month))}`),
  monthlySuggest: (assetId) => request('GET', '/api/monthly-profit/suggest', { query: { asset_id: assetId } }),
  // 매매 노트(0.27.0, 앱 제보 76)
  listNotes: (query) => request('GET', '/api/notes', { query }),
  getNote: (id) => request('GET', `/api/notes/${encodeURIComponent(String(id))}`),
  createNote: (body) => request('POST', '/api/notes', { body }),
  patchNote: (id, body) => request('PATCH', `/api/notes/${encodeURIComponent(String(id))}`, { body }),
  deleteNote: (id) => request('DELETE', `/api/notes/${encodeURIComponent(String(id))}`),

  // 통계·보유·태그(계산값은 응답에서만 만든다)
  tradeStats: (query) => request('GET', '/api/trades/stats', { query }),
  tradeTags: () => request('GET', '/api/trades/tags'),
  holdings: (query) => request('GET', '/api/holdings', { query }),
  // 증권사 기준으로 맞추기(0.24.0): 종목별 보유 기준점
  listBaselines: (query) => request('GET', '/api/holdings/baselines', { query }),
  putBaseline: (body) => request('PUT', '/api/holdings/baselines', { body }),
  deleteBaseline: (instrument, date) => request('DELETE', '/api/holdings/baselines', { query: { instrument, date } }),

  // 계정. 현재 비밀번호가 틀리면 401이므로 로그인이 끊긴 것으로 보지 않는다(session: false).
  changePassword: (currentPassword, newPassword) =>
    request('POST', '/api/auth/password', {
      body: { current_password: currentPassword, new_password: newPassword },
      session: false,
    }),

  /** CSV 가져오기. dryRun이면 검사만 한다. → {rows, valid, created, errors:[{row, field, message}]} */
  importTrades: (file, dryRun) => {
    const form = new FormData();
    form.append('file', file, file.name || 'trades.csv');
    return postForm(dryRun ? '/api/import/trades?dry_run=1' : '/api/import/trades', form);
  },

  // 버전과 이슈(버그 제보·요청). 계약 "이슈 (버그 제보·요청)"
  version: () => request('GET', '/api/version'),
  listIssues: (query) => request('GET', '/api/issues', { query }),
  getIssue: (id) => request('GET', issuePath(id)),
  createIssue: (body) => request('POST', '/api/issues', { body }),
  patchIssue: (id, patch) => request('PATCH', issuePath(id), { body: patch }),
  deleteIssue: (id) => request('DELETE', issuePath(id)),
  /** 첨부 한 장 → Issue. 3장 넘으면 422, 5MB·4천만 화소 넘으면 413, 이미지가 아니면 415. */
  addIssueAttachment: (id, file) => {
    const form = new FormData();
    form.append('file', file, file.name || 'screenshot');
    return postForm(`${issuePath(id)}/attachments`, form);
  },
  deleteIssueAttachment: (id, attachmentId) =>
    request('DELETE', `${issuePath(id)}/attachments/${encodeURIComponent(String(attachmentId))}`),

  // GitHub Issues 연동(계약 F16). 기존 Issue 응답은 그대로이고 GitHub 정보는 별도 경로로 읽는다.
  // 입력 키는 계약 그대로만 보낸다(모르는 키는 서버가 거절한다).
  githubIntegration: () => request('GET', '/api/integrations/github'),
  issueGithub: (id) => request('GET', `${issuePath(id)}/github`),
  previewIssueGithub: (id, title, summary) =>
    request('POST', `${issuePath(id)}/github/preview`, { body: { title, summary } }),
  publishIssueGithub: (id, title, summary, previewHash) =>
    request('POST', `${issuePath(id)}/github/publish`, { body: { title, summary, preview_hash: previewHash, confirm: true } }),
  refreshIssueGithub: (id) => request('POST', `${issuePath(id)}/github/refresh`, { body: {} }),
  syncIssueGithub: (id) => request('POST', `${issuePath(id)}/github/sync`, { body: { confirm: true } }),

  // 앱 업데이트 알림(계약 F18). 알림은 덤이라 401이어도 로그인 화면으로 넘기지 않는다(session: false).
  // → {available, latest:{version_name, version_code, size, sha256, published_at}|null}
  androidApp: () => request('GET', '/api/app/android', { session: false }),

  // 서버 옮기기(계약 F37). 안내라서 401이어도 로그인 화면으로 넘기지 않는다. → {move_to: 출처|null, app_min}
  serverMove: () => request('GET', '/api/server/move', { session: false }),
};

function issuePath(id) {
  return `/api/issues/${encodeURIComponent(String(id))}`;
}

/** multipart POST(파일 하나). 오류는 request()와 같은 방식으로 던진다. */
async function postForm(path, form) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      body: form,
    });
  } catch {
    throw new ApiError(0, NETWORK_MESSAGE);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    if (response.status === 401) notifyUnauthorized();
    const error = new ApiError(response.status, messageFor(response.status, data), fieldOf(data));
    noteServerMoved(response.status, data, error);
    throw error;
  }
  if (!data || typeof data !== 'object') throw new ApiError(response.status, '서버 응답을 읽지 못했습니다.');
  return data;
}

/** 내려받기 주소(쿠키로 인증되는 같은 출처 GET). */
export const DOWNLOADS = {
  tradesCsv: '/api/export/trades.csv',
  backup: '/api/export/backup',
};

/**
 * 사진 한 장을 올린다. 장별 진행률을 보여 주려고 XMLHttpRequest를 쓴다.
 * 파일 형식은 여기서 걸러내지 않는다(MIME이 비어 있어도 서버가 실제 내용으로 판정한다).
 * @returns {Promise<{items: object[], duplicates: object[]}>}
 */
export function uploadFile(file, metadata, { onProgress, onStart, lastModified = file.lastModified } = {}) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('files', file, file.name || 'capture');
    if (metadata) form.append('metadata', JSON.stringify(metadata));
    // 파일 시각은 사용자 지정 dates와 구분한다. EXIF 등 날짜 우선순위는 서버가 판단한다.
    const stamp = Number.isSafeInteger(lastModified) && lastModified > 0 && lastModified <= 253402300799999
      ? lastModified : null;
    form.append('file_metadata', JSON.stringify([{ last_modified: stamp }]));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/assets');
    xhr.setRequestHeader('Accept', 'application/json');

    xhr.upload.addEventListener('progress', (event) => {
      if (onProgress && event.lengthComputable) onProgress(event.loaded, event.total);
    });
    xhr.addEventListener('load', () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (data && typeof data === 'object') resolve(data);
        else reject(new ApiError(xhr.status, '서버 응답을 읽지 못했습니다.'));
        return;
      }
      if (xhr.status === 401) notifyUnauthorized();
      const error = new ApiError(xhr.status, messageFor(xhr.status, data), fieldOf(data));
      noteServerMoved(xhr.status, data, error);
      reject(error);
    });
    xhr.addEventListener('error', () => reject(new ApiError(0, NETWORK_MESSAGE)));
    xhr.addEventListener('abort', () => reject(new ApiError(-1, '올리기를 취소했습니다.')));

    if (onStart) onStart(xhr);
    xhr.send(form);
  });
}
