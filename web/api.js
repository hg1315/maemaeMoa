// 서버 호출. 계약: docs/api-contract.md
// 오류 본문은 {"detail": "한국어 문장"} 하나다. 그 문장을 그대로 보여 주고, 없을 때만 아래 기본 문구를 쓴다.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status; // 0: 연결 실패, -1: 사용자가 취소
  }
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
    throw new ApiError(response.status, messageFor(response.status, data));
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
  setup: (username, password) =>
    request('POST', '/api/auth/setup', { body: { username, password }, session: false }),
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
  stats: () => request('GET', '/api/stats'),

  analysisStatus: () => request('GET', '/api/analysis/status'),
  analyze: (id) => request('POST', `${assetPath(id)}/analyze`),

  // 거래와 대시보드
  dashboard: (query) => request('GET', '/api/dashboard', { query }),
  listTrades: (query) => request('GET', '/api/trades', { query }),
  createTrade: (body) => request('POST', '/api/trades', { body }),
  patchTrade: (id, patch) => request('PATCH', `/api/trades/${encodeURIComponent(String(id))}`, { body: patch }),
  deleteTrade: (id) => request('DELETE', `/api/trades/${encodeURIComponent(String(id))}`),
  confirmTrades: (body) => request('POST', '/api/trades/confirm', { body }),
};

/**
 * 사진 한 장을 올린다. 장별 진행률을 보여 주려고 XMLHttpRequest를 쓴다.
 * 파일 형식은 여기서 걸러내지 않는다(MIME이 비어 있어도 서버가 실제 내용으로 판정한다).
 * @returns {Promise<{items: object[], duplicates: object[]}>}
 */
export function uploadFile(file, metadata, { onProgress, onStart } = {}) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('files', file, file.name || 'capture');
    if (metadata) form.append('metadata', JSON.stringify(metadata));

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
      reject(new ApiError(xhr.status, messageFor(xhr.status, data)));
    });
    xhr.addEventListener('error', () => reject(new ApiError(0, NETWORK_MESSAGE)));
    xhr.addEventListener('abort', () => reject(new ApiError(-1, '올리기를 취소했습니다.')));

    if (onStart) onStart(xhr);
    xhr.send(form);
  });
}
