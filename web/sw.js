// 매매모아 서비스 워커(범위 /). 계약: "설치(PWA)·테마".
// - 앱 껍데기(HTML·CSS·JS·아이콘)만 캐시한다. /api/ 아래(JSON과 캡처 이미지)는 절대 캐시하지 않는다.
// - 껍데기도 네트워크를 먼저 쓰고, 연결할 수 없을 때만 캐시를 쓴다(배포하면 바로 새 화면).
// - 새 버전을 배포하면 VERSION을 올린다. 활성화할 때 이전 버전의 캐시를 모두 지운다.

const VERSION = 'moa-shell-v8';

const SHELL = [
  '/',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/static/styles.css',
  '/static/theme-boot.js',
  '/static/app.js',
  '/static/analysis.js',
  '/static/api.js',
  '/static/charts.js',
  '/static/collections.js',
  '/static/components.js',
  '/static/dates.js',
  '/static/dom.js',
  '/static/format.js',
  '/static/grid.js',
  '/static/icons.js',
  '/static/issues.js',
  '/static/pwa.js',
  '/static/state.js',
  '/static/table.js',
  '/static/theme.js',
  '/static/trades.js',
  '/static/treemap.js',
  '/static/upload.js',
  '/static/view-asset.js',
  '/static/view-captures.js',
  '/static/view-dashboard.js',
  '/static/view-dates.js',
  '/static/view-holdings.js',
  '/static/view-instruments.js',
  '/static/view-map.js',
  '/static/view-settings.js',
  '/static/view-stats.js',
  '/static/view-trades.js',
  '/static/fonts/LaundryGothic-Regular.woff2',
  '/static/fonts/LaundryGothic-Bold.woff2',
  '/static/icons/logo.svg',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/icon-maskable-192.png',
  '/static/icons/icon-maskable-512.png',
];

const OFFLINE_HTML = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>매매모아</title><link rel="stylesheet" href="/static/styles.css"></head>
<body><div class="boot"><p>서버에 연결할 수 없습니다.</p><p>네트워크와 서버가 켜져 있는지 확인한 뒤 다시 여세요.</p>
<a class="btn" href="/">다시 시도</a></div></body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL.map((path) => new Request(path, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** 껍데기로 볼 같은 출처 경로인가(/api/는 절대 아니다). */
function isShell(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  return url.pathname === '/' || url.pathname.startsWith('/static/') || SHELL.includes(url.pathname);
}

async function networkFirst(request, key) {
  const cache = await caches.open(VERSION);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') await cache.put(key, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    if (request.mode === 'navigate') {
      return new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // /api/ 아래와 다른 출처는 서비스 워커가 손대지 않는다(캐시에 넣지도 꺼내지도 않는다).
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    // 앱은 한 화면(/)이다. 다른 경로로 들어와도 연결이 없으면 캐시한 / 를 보여 준다.
    event.respondWith(networkFirst(request, url.pathname === '/' ? request : '/'));
    return;
  }
  if (!isShell(url)) return;
  event.respondWith(networkFirst(request, request));
});
