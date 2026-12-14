// 직접 그린 단순한 선 아이콘(24×24, 선 굵기 2로 통일). 다른 앱의 아이콘을 베끼지 않는다.
// 색은 currentColor라 글자 색을 따른다. 장식이므로 aria-hidden.

const NS = 'http://www.w3.org/2000/svg';

// 각 아이콘: [태그, 속성] 목록
const SHAPES = {
  home: [['path', { d: 'M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z' }]],
  calendar: [
    ['rect', { x: 3.5, y: 5, width: 17, height: 15, rx: 3 }],
    ['path', { d: 'M3.5 10h17M8 3v4M16 3v4' }],
  ],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  notebook: [
    ['rect', { x: 5, y: 3, width: 15, height: 18, rx: 2 }],
    ['path', { d: 'M3 7h4M3 12h4M3 17h4M10 8h6M10 12h6M10 16h3' }],
  ],
  pin: [['path', { d: 'm8 3 8 0-1 6 3 3v2H6v-2l3-3-1-6M12 14v7' }]],
  captures: [
    ['rect', { x: 3.5, y: 3.5, width: 7, height: 10, rx: 2 }],
    ['rect', { x: 13.5, y: 3.5, width: 7, height: 6, rx: 2 }],
    ['rect', { x: 3.5, y: 16.5, width: 7, height: 4, rx: 1.5 }],
    ['rect', { x: 13.5, y: 12.5, width: 7, height: 8, rx: 2 }],
  ],
  instruments: [['path', { d: 'M4 19.5h16M6.5 16V11M11 16V6.5M15.5 16v-7M20 16V4.5' }]],
  gear: [
    ['circle', { cx: 12, cy: 12, r: 3 }],
    ['path', { d: 'M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7' }],
    ['circle', { cx: 12, cy: 12, r: 6.5 }],
  ],
  search: [
    ['circle', { cx: 11, cy: 11, r: 6.5 }],
    ['path', { d: 'm16 16 4.5 4.5' }],
  ],
  back: [['path', { d: 'M14.5 5 7.5 12l7 7' }]],
  chevron: [['path', { d: 'm9.5 6 6 6-6 6' }]],
  close: [['path', { d: 'M6 6l12 12M18 6 6 18' }]],
  check: [['path', { d: 'm5 12.5 4.5 4.5L19 7.5' }]],
  trash: [['path', { d: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 11v5.5M13.5 11v5.5' }]],
  folderPlus: [
    ['path', { d: 'M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z' }],
    ['path', { d: 'M12 11v6M9 14h6' }],
  ],
  tag: [
    ['path', { d: 'M3.5 12.2V5a1.5 1.5 0 0 1 1.5-1.5h7.2l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.4 6.4a1.5 1.5 0 0 1-2.1 0z' }],
    ['circle', { cx: 8.5, cy: 8.5, r: 1.5 }],
  ],
  kind: [
    ['rect', { x: 4, y: 4, width: 6.5, height: 6.5, rx: 1.5 }],
    ['rect', { x: 13.5, y: 4, width: 6.5, height: 6.5, rx: 1.5 }],
    ['rect', { x: 4, y: 13.5, width: 6.5, height: 6.5, rx: 1.5 }],
    ['circle', { cx: 16.75, cy: 16.75, r: 3.25 }],
  ],
  checkCircle: [
    ['circle', { cx: 12, cy: 12, r: 8.5 }],
    ['path', { d: 'm8 12.3 2.8 2.8L16.2 9.5' }],
  ],
  list: [['path', { d: 'M8.5 6.5h11M8.5 12h11M8.5 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01' }]],
  edit: [['path', { d: 'M4.5 19.5h4l10-10a2.1 2.1 0 0 0-3-3l-10 10zM13.5 7.5l3 3' }]],
  refresh: [['path', { d: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4' }]],
  // 바깥 링크(GitHub 등 다른 사이트로 열림)
  external: [['path', { d: 'M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 18V8a1.5 1.5 0 0 1 1.5-1.5H10' }]],
  download: [['path', { d: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14' }]],
  image: [
    ['rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 3 }],
    ['circle', { cx: 9, cy: 10, r: 1.8 }],
    ['path', { d: 'm20.5 16-4.5-4.5-8 8' }],
  ],
  pen: [['path', { d: 'M5 19l1-4 9.5-9.5a2.1 2.1 0 0 1 3 3L9 18zM13.5 7.5l3 3' }]],
  zoom: [
    ['circle', { cx: 11, cy: 11, r: 6.5 }],
    ['path', { d: 'm16 16 4.5 4.5M11 8.5v5M8.5 11h5' }],
  ],
  // 비밀번호 보기 / 숨기기
  eye: [
    ['path', { d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z' }],
    ['circle', { cx: 12, cy: 12, r: 3 }],
  ],
  eyeOff: [
    ['path', { d: 'M9.9 5.8A10 10 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.6 6.9C4 8.6 2.5 12 2.5 12s3.5 6.5 9.5 6.5a9 9 0 0 0 4.3-1.1' }],
    ['path', { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2M4 4l16 16' }],
  ],
  // 말풍선 + 느낌표: 버그 제보·요청(index.html의 상단 바 아이콘과 같은 그림)
  report: [
    ['path', { d: 'M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V16.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z' }],
    ['path', { d: 'M12 8v3.5M12 14h.01' }],
  ],
};

/** 아이콘 하나. size는 화면 픽셀(기본 24). */
export function icon(name, { size = 24, className = 'icon' } = {}) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of SHAPES[name] || []) {
    const el = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    svg.append(el);
  }
  return svg;
}
