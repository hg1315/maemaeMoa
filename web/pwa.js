// 홈 화면 설치(PWA): 서비스 워커 등록과 설치 안내. 서비스 워커는 앱 껍데기만 캐시한다(web/sw.js).
// 서비스 워커는 HTTPS나 localhost에서만 쓸 수 있으므로, 그 밖에서는 조용히 건너뛴다(앱은 그대로 동작한다).

let deferredPrompt = null;
const listeners = new Set();

function notify() {
  for (const fn of listeners) fn();
}

export function onInstallChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function initPwa() {
  window.addEventListener('beforeinstallprompt', (event) => {
    // 브라우저가 알아서 띄우는 안내 대신 설정 화면의 '홈 화면에 설치' 단추로 연다.
    event.preventDefault();
    deferredPrompt = event;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const register = () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
      // 등록하지 못해도 앱은 동작한다(오프라인 화면만 없다).
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/** 홈 화면 앱으로 열렸는가. */
export function isStandalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  } catch {
    return false;
  }
}

export function canPromptInstall() {
  return deferredPrompt !== null;
}

/** 설치 창을 띄운다. 설치했으면 true. */
export async function promptInstall() {
  const event = deferredPrompt;
  if (!event) return false;
  deferredPrompt = null;
  notify();
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return Boolean(choice && choice.outcome === 'accepted');
  } catch {
    return false;
  }
}

/** 서비스 워커가 이 페이지를 맡고 있는가(오프라인 화면을 쓸 수 있는가). */
export function swSupported() {
  return 'serviceWorker' in navigator && window.isSecureContext;
}
