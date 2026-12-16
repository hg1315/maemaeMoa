// 계약 0.28.0: 홈 분할 보기의 공통 전환·60px/각도·제외 영역·무진동·움직임 줄이기.
// node tests/check_home_swipe.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const noop = () => {};
let modal = false;
const vibrations = [];
Object.assign(globalThis, {
  window: globalThis, innerWidth: 360, addEventListener: noop,
  localStorage: { getItem: () => null },
  document: { querySelector: () => modal ? {} : null },
  getComputedStyle: (node) => ({ overflowX: node.overflowX || 'visible' }),
});
Object.defineProperty(globalThis, 'navigator', { value: { vibrate: (pattern) => vibrations.push(pattern) }, configurable: true });
const { attachSegmentSwipe, segmentSwipeOutcome, segmentSwipeStart } = await import('../web/components.js');
for (const [dx, dy, flags, expected] of [
  [-60, 0, {}, 1], [60, 0, {}, -1], [-59, 0, {}, 0], [-60, 30, {}, 1], [-60, 31, {}, 0],
  [-100, 80, {}, 0], [-120, 0, { canNext: false }, 0], [120, 0, { canPrev: false }, 0],
]) assert.equal(segmentSwipeOutcome(dx, dy, flags), expected);

class Element {
  constructor(tag = 'div', classes = '', parent = null) {
    this.tag = tag; this.classes = classes.split(' '); this.parentElement = parent; this.events = {};
    this.attrs = {}; this.isConnected = true; this.clientWidth = 320; this.style = { removeProperty: noop };
    this.classList = { remove: noop }; this.animate = () => { throw Error('보기 효과는 기존 라우터가 처리한다'); };
  }
  addEventListener(name, fn) { this.events[name] = fn; }
  getBoundingClientRect() { return { width: 320 }; }
  contains(target) { for (let n = target; n; n = n.parentElement) if (n === this) return true; return false; }
  closest(selector) {
    const matches = (n, part) => part.startsWith('.') ? n.classes.includes(part.slice(1))
      : part.startsWith('[contenteditable]') ? 'contenteditable' in n.attrs && n.attrs.contenteditable !== 'false'
      : part === '[role="dialog"]' ? n.attrs.role === 'dialog'
      : part === '[data-no-swipe]' ? 'data-no-swipe' in n.attrs : n.tag === part;
    for (let n = this; n; n = n.parentElement) if (selector.split(',').some((part) => matches(n, part.trim()))) return n;
    return null;
  }
}
const keys = ['summary', 'stats', 'holdings'];
const root = new Element(), content = new Element('p', '', root);
assert.equal(segmentSwipeStart(root, content), true);
assert.equal(segmentSwipeStart(root, new Element()), false);
for (const tag of ['input', 'textarea', 'select', 'button', 'table', 'svg', 'canvas', 'dialog']) {
  assert.equal(segmentSwipeStart(root, new Element(tag, '', root)), false, tag);
}
for (const cls of ['table-box', 'chart', 'segmented', 'pill-row', 'chip-row', 'chips']) {
  const parent = new Element('div', cls, root);
  assert.equal(segmentSwipeStart(root, new Element('span', '', parent)), false, cls);
}
for (const overflowX of ['auto', 'scroll']) {
  const parent = new Element('div', '', root); parent.overflowX = overflowX;
  assert.equal(segmentSwipeStart(root, new Element('span', '', parent)), false);
}
for (const [key, value] of [['contenteditable', ''], ['contenteditable', 'true'], ['role', 'dialog'], ['data-no-swipe', '']]) {
  const target = new Element('div', '', root); target.attrs[key] = value;
  assert.equal(segmentSwipeStart(root, target), false);
}
modal = true; assert.equal(segmentSwipeStart(root, content), false); modal = false;
for (const reduced of [false, true]) {
  window.matchMedia = () => ({ matches: reduced });
  const el = new Element(), target = new Element('span', '', el);
  let current = 'summary'; const moves = [];
  attachSegmentSwipe(el, { keys, getValue: () => current, onChange: (value) => { moves.push(value); current = value; } });
  const point = (x, y, time = 0, patch = {}) => ({ pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: y, timeStamp: time, target, ...patch });
  const swipe = (dx, dy = 0, patch = {}) => {
    el.events.pointerdown(point(180, 200, 0, patch));
    el.events.pointermove(point(180 + dx, 200 + dy, 100, patch));
    el.events.pointerup(point(180 + dx, 200 + dy, 200, patch));
  };
  swipe(80); assert.equal(current, 'summary', '맨 처음에서 이전 없음');
  swipe(-59); assert.equal(current, 'summary', '짧고 빠른 밀기도 60px 미만은 무시');
  swipe(-80, 60); assert.equal(current, 'summary', '각도가 큰 대각선은 무시');
  swipe(4, 100); assert.equal(current, 'summary', '세로 스크롤 유지');
  let prevented = false;
  el.events.touchmove({ touches: [{}], cancelable: true, preventDefault: () => prevented = true });
  assert.equal(prevented, false);
  swipe(-80, 0, { pointerType: 'mouse' }); assert.equal(current, 'summary');
  el.events.pointerdown(point(20, 200)); el.events.pointermove(point(120, 200)); el.events.pointerup(point(120, 200));
  assert.equal(current, 'summary', '화면 가장자리는 뒤로가기 영역');
  modal = true; swipe(-80); modal = false; assert.equal(current, 'summary');
  for (const tag of ['input', 'table', 'svg']) { swipe(-80, 0, { target: new Element(tag, '', el) }); assert.equal(current, 'summary'); }
  el.events.pointerdown(point(180, 200)); el.events.pointermove(point(80, 200)); el.events.pointercancel(point(80, 200));
  assert.equal(current, 'summary', '취소한 밀기 무시');
  el.events.pointerdown(point(180, 200)); el.events.pointerdown(point(160, 200, 0, { pointerId: 2, isPrimary: false }));
  el.events.pointermove(point(80, 200)); el.events.pointerup(point(80, 200)); assert.equal(current, 'summary', '두 손가락 무시');
  swipe(-80); assert.equal(current, 'stats'); swipe(-80); assert.equal(current, 'holdings');
  swipe(-100); assert.equal(current, 'holdings', '맨 끝에서 다음 없음');
  swipe(80); assert.equal(current, 'stats'); swipe(80); assert.equal(current, 'summary');
  assert.deepEqual(moves, ['stats', 'holdings', 'stats', 'summary']);
  let blocked = false;
  el.events.click({ isTrusted: true, preventDefault: () => blocked = true, stopPropagation: noop });
  assert.equal(blocked, true, '밀기 뒤 클릭을 캡처 단계에서 차단한다');
}
assert.deepEqual(vibrations, [], '모든 밀기에 진동 없음');

// 클릭과 밀기는 실제 홈의 selectView 하나를 사용하고 기간·scope를 같은 주소로 보낸다.
const read = (name) => readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8');
const source = read('view-dashboard.js'), app = read('app.js');
const hashFn = source.match(/export function dashboardHash\([^]*?\n\}/)[0].replace('export ', '');
const controlSource = source.slice(source.indexOf('  const selectView ='), source.indexOf('  const chips =', source.indexOf('  const selectView =')));
const visited = []; let prevented = false;
const sandbox = { HOME_VIEW_KEYS: keys, DASH_VIEWS: keys.map((key) => [key, key]), URLSearchParams,
  period: { key: 'm', month: '2026-10' }, scope: 'confirmed', view: 'summary', ctx: { go: (hash) => visited.push(hash) },
  h: (tag, props, ...children) => ({ tag, props, children: children.flat() }) };
runInNewContext(`${hashFn}\n${controlSource}\nthis.control = { selectView, viewNav };`, sandbox);
sandbox.control.viewNav.children[1].props.onclick({ button: 0, preventDefault: () => prevented = true });
const clicked = visited.at(-1); assert.equal(prevented, true);
sandbox.control.selectView('stats'); assert.equal(visited.at(-1), clicked);
assert.equal(clicked, '#/home?view=stats&period=m&month=2026-10&scope=confirmed');
const before = visited.length;
sandbox.control.viewNav.children[2].props.onclick({ button: 0, ctrlKey: true }); assert.equal(visited.length, before);
assert.match(source, /attachSegmentSwipe\(body, \{ keys: HOME_VIEW_KEYS, getValue: \(\) => view, onChange: selectView \}\)/);
const navFn = app.match(/function navKind\([^]*?\n\}/)[0];
const nav = { HOME_VIEW_KEYS: keys, URLSearchParams, lastNav: { name: 'home', key: '/home', root: true }, isRootTab: () => true };
runInNewContext(`${navFn}\nthis.navKind = navKind;`, nav);
assert.equal(nav.navKind({ name: 'home', key: '/home?view=stats' }, 'forward'), 'forward');
nav.lastNav.key = '/home?view=holdings'; assert.equal(nav.navKind({ name: 'home', key: '/home' }, 'back'), 'back');
assert.match(app, /reducedMotion\(\) \|\| document.hidden/);
console.log('OK: 홈 공통 전환·주소·60px·각도·제외 영역·경계·취소·다중 터치·무진동·움직임 줄이기');
