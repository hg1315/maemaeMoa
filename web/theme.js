// 테마: 시스템(prefers-color-scheme) / 밝게 / 어둡게. 선택은 이 기기의 localStorage에만 둔다(금융 데이터는 넣지 않는다).
// 읽기·쓰기가 막혀도 화면은 뜨고, 그때는 이번 방문에만 적용된다.

const KEY = 'moa-theme';
export const THEMES = [
  ['system', '시스템'],
  ['light', '밝게'],
  ['dark', '어둡게'],
];
const META_COLORS = { light: '#f2f3f5', dark: '#0e1013' }; // 화면 바탕(--bg)

export function readTheme() {
  try {
    const saved = window.localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    const now = document.documentElement.getAttribute('data-theme');
    return now === 'light' || now === 'dark' ? now : 'system';
  }
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
  else root.removeAttribute('data-theme');
  // 주소 표시줄 색: 고른 테마가 있으면 그 색, 아니면 시스템 설정별 기본값.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const media = meta.getAttribute('media') || '';
    const system = media.includes('dark') ? 'dark' : 'light';
    meta.setAttribute('content', META_COLORS[theme === 'system' ? system : theme]);
  }
}

/** 테마를 바꾼다. 저장했으면 true, 저장하지 못했으면(이번에만 적용) false. */
export function setTheme(theme) {
  const next = theme === 'light' || theme === 'dark' ? theme : 'system';
  applyTheme(next);
  try {
    if (next === 'system') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, next);
    return true;
  } catch {
    return false;
  }
}
