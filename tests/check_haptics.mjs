// 계약 0.25.0: 기기별 햅틱 설정·공통 진동·사용자 조작만의 피드백.
// 실행: node tests/check_haptics.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const noop = () => {};
const values = new Map();
let storageBlocked = false;
const store = {
  getItem(key) { if (storageBlocked) throw Error('저장소 차단'); return values.get(key) ?? null; },
  setItem(key, value) { if (storageBlocked) throw Error('저장소 차단'); values.set(key, value); },
};
const listeners = [];
const toastNode = { hidden: true, replaceChildren: noop, classList: { add: noop, remove: noop } };
Object.assign(globalThis, {
  window: globalThis, localStorage: store, sessionStorage: store, addEventListener: noop,
  setTimeout: () => 1, clearTimeout: noop,
  location: { hash: '', href: 'http://127.0.0.1/', origin: 'http://127.0.0.1' },
  document: {
    addEventListener: (...args) => listeners.push(args),
    documentElement: { getAttribute: () => null, setAttribute: noop },
    querySelector: () => null, getElementById: () => toastNode,
  },
});
const calls = [];
const platform = { vibrate: (value) => calls.push(value), userActivation: { isActive: true, hasBeenActive: true } };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: platform });
const { readHaptics, setHaptics, vibrate, initHaptics, toast, attachSwipe } = await import('../web/components.js');

// 처음에는 켜짐. 단발·실패 패턴은 공통 함수를 통해 그대로 전달한다.
assert.equal(readHaptics(), true);
vibrate();
vibrate([15, 60, 15]);
assert.deepEqual(calls.splice(0), [15, [15, 60, 15]]);
assert.equal(setHaptics(false), true);
assert.equal(values.get('moa.haptics'), 'off');
vibrate(12);
vibrate([15, 60, 15]);
assert.deepEqual(calls, [], '꺼짐이면 단발·실패 패턴 모두 플랫폼을 호출하지 않는다');
assert.equal(readHaptics(), false);
setHaptics(true);
assert.equal(values.get('moa.haptics'), 'on');
vibrate(12);
assert.deepEqual(calls.splice(0), [12]);

// 비동기 저장 결과는 이전 사용자 조작이 있으면 허용하되 첫 화면부터 울리지 않는다.
platform.userActivation = { isActive: false, hasBeenActive: true };
vibrate(12);
assert.deepEqual(calls.splice(0), [12]);
platform.userActivation = { isActive: false, hasBeenActive: false };
vibrate(12);
assert.equal(calls.length, 0);
platform.userActivation.isActive = true;

// API 없음·플랫폼 오류는 사용자 화면을 방해하지 않는다.
delete platform.vibrate;
assert.doesNotThrow(() => vibrate(12));
platform.vibrate = () => { throw Error('지원 안 함'); };
assert.doesNotThrow(() => vibrate([15, 60, 15]));
platform.vibrate = (value) => calls.push(value);

// 저장소가 막혀도 기본 켜짐, 이번 방문에 끈 상태는 즉시 적용한다.
storageBlocked = true;
assert.equal(readHaptics(), true);
assert.equal(setHaptics(false), false);
vibrate(12);
assert.equal(calls.length, 0);
assert.equal(setHaptics(true), false);
vibrate(12);
assert.deepEqual(calls.splice(0), [12]);
storageBlocked = false;
setHaptics(true);

// 메뉴 이벤트는 한 번만 등록한다. 프로그램 클릭·비활성·보조 클릭·수정키는 제외한다.
initHaptics(); initHaptics();
assert.equal(listeners.length, 1);
assert.equal(listeners[0][0], 'click', '스크롤·이동 이벤트를 구독하지 않는다');
const click = listeners[0][1];
const control = { disabled: false, getAttribute: () => null };
const event = { isTrusted: true, button: 0, target: { closest: (selector) => {
  for (const name of ['.tab', '.tab-plus', '.seg-btn', '.period-step-btn', '.month-choice', '.zoom-cell']) assert.ok(selector.includes(name));
  return control;
} } };
click(event);
assert.deepEqual(calls.splice(0), [12], '메뉴·기간 조작은 가벼운 진동 한 번');
for (const patch of [{ isTrusted: false }, { button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) click({ ...event, ...patch });
control.disabled = true; click(event); control.disabled = false;
control.getAttribute = () => 'true'; click(event); control.getAttribute = () => null;
assert.equal(calls.length, 0);
setHaptics(false); click(event);
assert.equal(calls.length, 0);
setHaptics(true);

// DOM 전파 순서를 흉내 내어 달력의 캡처 단계 클릭 차단과 문서 햅틱을 함께 검사한다.
function dispatchClick(capture, patch = {}) {
  let stopped = false;
  const clickEvent = { ...event, defaultPrevented: false, ...patch,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { stopped = true; },
  };
  const isCapture = (options) => options === true || options?.capture === true;
  for (const [name, fn, options] of listeners) if (name === 'click' && isCapture(options)) fn(clickEvent);
  capture(clickEvent);
  if (!stopped) {
    for (const [name, fn, options] of listeners) if (name === 'click' && !isCapture(options)) fn(clickEvent);
  }
  return clickEvent;
}

// 저장 등 명시한 결과만 진동하고 일반 알림·백그라운드 갱신은 무음이다.
toast('백그라운드 갱신');
assert.equal(calls.length, 0);
toast('저장 성공', { tone: 'success' });
toast('저장 실패', { tone: 'error' });
assert.deepEqual(calls.splice(0), [12, [15, 60, 15]]);
setHaptics(false);
toast('저장 성공', { tone: 'success' });
toast('저장 실패', { tone: 'error' });
assert.equal(calls.length, 0);
setHaptics(true);

// 달력 밀기는 정상 전환·취소 모두 무음이다. 밀기 뒤 클릭 차단과 일반 탭 진동은 유지한다.
window.innerWidth = 360;
for (const reduced of [true, false]) {
  window.matchMedia = () => ({ matches: reduced });
  const handlers = {};
  const target = { isConnected: true, style: { setProperty: noop, removeProperty: noop },
    classList: { add: noop, remove: noop }, getBoundingClientRect: () => ({ width: 320 }) };
  const el = { isConnected: true, clientWidth: 320, addEventListener: (name, fn) => { handlers[name] = fn; } };
  let moved = 0;
  attachSwipe(el, { resolve: () => ({ target, canPrev: true, canNext: true, go: () => { moved += 1; } }) });
  const pointer = (x, y, time) => ({ pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: x, clientY: y, timeStamp: time });
  const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
  handlers.pointerdown(pointer(200, 200, 0));
  handlers.pointermove(pointer(202, 290, 200));
  handlers.pointerup(pointer(202, 290, 400));
  await settle();
  assert.equal(calls.length, 0, '세로 스크롤에는 진동하지 않는다');
  handlers.pointerdown(pointer(200, 200, 0));
  handlers.pointermove(pointer(180, 200, 200));
  handlers.pointerup(pointer(180, 200, 400));
  await settle();
  assert.equal(dispatchClick(handlers.click).defaultPrevented, true, '짧은 밀기 뒤 클릭을 차단한다');
  assert.equal(calls.length, 0, '짧은 밀기에는 진동하지 않는다');
  handlers.pointerdown(pointer(200, 200, 0));
  handlers.pointermove(pointer(100, 200, 200));
  handlers.pointerup(pointer(200, 200, 400));
  await settle();
  assert.equal(dispatchClick(handlers.click).defaultPrevented, true, '원위치로 돌아온 밀기 뒤 클릭도 차단한다');
  assert.equal(calls.length, 0, '전환이 취소된 밀기 뒤 클릭에는 진동하지 않는다');
  handlers.pointerdown(pointer(200, 200, 0));
  handlers.pointermove(pointer(100, 200, 200));
  handlers.pointercancel(pointer(100, 200, 400));
  await settle();
  assert.equal(calls.length, 0, '취소된 밀기에는 진동하지 않는다');
  for (const endX of [100, 300]) {
    handlers.pointerdown(pointer(200, 200, 0));
    handlers.pointermove(pointer(endX, 200, 200));
    handlers.pointerup(pointer(endX, 200, 400));
    await settle();
    assert.equal(calls.length, 0, '이전·다음 기간으로 정상 전환하는 밀기에도 진동하지 않는다');
    assert.equal(dispatchClick(handlers.click, { isTrusted: false }).defaultPrevented, false, '기간 전환의 프로그램 클릭은 유지한다');
    assert.equal(dispatchClick(handlers.click).defaultPrevented, true, '정상 전환 뒤 생성된 클릭을 차단한다');
    assert.equal(calls.length, 0, '밀기 뒤 프로그램 클릭·차단된 클릭에도 진동하지 않는다');
    handlers.pointerdown(pointer(200, 200, 500));
    handlers.pointerup(pointer(200, 200, 550));
    assert.equal(dispatchClick(handlers.click).defaultPrevented, false, '다음 일반 탭은 막지 않는다');
    assert.deepEqual(calls.splice(0), [12], '일반 탭의 진동은 한 번 유지한다');
  }
  assert.equal(moved, 2, '진동 없이도 이전·다음 기간 전환은 유지한다');
}

dispatchClick((clickEvent) => clickEvent.preventDefault());
assert.deepEqual(calls.splice(0), [12], '앱이 직접 처리하는 메뉴 링크의 preventDefault는 진동을 막지 않는다');

// 설정 스위치: 접근성 이름·설명·상태, 끄기는 무음, 켜기는 즉시 한 번.
function h(tag, props, ...children) {
  return { tag, props: { ...props }, children: children.flat(), textContent: '',
    setAttribute(key, value) { this.props[key] = value; },
  };
}
const settings = readFileSync(new URL('../web/view-settings.js', import.meta.url), 'utf8');
const cardSource = settings.slice(settings.indexOf('function hapticsCard()'), settings.indexOf('// ---------- CSV'));
let serial = 0;
const card = runInNewContext(`${cardSource}\nhapticsCard();`, { h, uid: () => `h-${++serial}`, readHaptics, setHaptics, vibrate });
const row = card.children[0];
const label = row.children[0].children[0];
const desc = row.children[0].children[1];
const toggle = row.children[1];
assert.equal(label.children[0], '햅틱(진동)');
assert.equal(desc.children[0], '누를 때 짧게 진동합니다. 앱 0.21.0 이상에서 동작');
assert.equal(toggle.tag, 'button');
assert.equal(toggle.props.type, 'button');
assert.equal(toggle.props.role, 'switch');
assert.equal(toggle.props['aria-labelledby'], label.props.id);
assert.equal(toggle.props['aria-describedby'], desc.props.id);
assert.equal(toggle.props['aria-checked'], 'true');
toggle.props.onclick();
assert.equal(readHaptics(), false);
assert.equal(toggle.props['aria-checked'], 'false');
assert.equal(calls.length, 0);
toggle.props.onclick();
assert.equal(readHaptics(), true);
assert.equal(toggle.props['aria-checked'], 'true');
assert.deepEqual(calls.splice(0), [12]);

// 캡처 길게 누르기는 확정된 선택에 한 번만. 움직임·손 뗌으로 취소하면 무음이다.
const grid = readFileSync(new URL('../web/grid.js', import.meta.url), 'utf8');
const pressSource = grid.slice(grid.indexOf('// 길게 누르면 선택을 시작한다'), grid.indexOf("btn.addEventListener('contextmenu'"));
const pressHandlers = {};
const timers = new Map();
let timerSerial = 0, selected = 0;
const selection = { active: false, start() { selected += 1; }, toggle() { selected += 1; } };
runInNewContext(pressSource, {
  btn: { addEventListener: (name, fn) => { pressHandlers[name] = fn; } }, selection,
  asset: { id: 'synthetic-haptics' }, LONG_PRESS_MS: 450, vibrate,
  setTimeout(fn, delay) { assert.equal(delay, 450); const id = ++timerSerial; timers.set(id, fn); return id; },
  clearTimeout(id) { timers.delete(id); },
});
const fireTimers = () => { const pending = [...timers.values()]; timers.clear(); for (const fn of pending) fn(); };
const start = { button: 0, clientX: 100, clientY: 100 };
pressHandlers.pointerdown(start);
pressHandlers.pointermove({ clientX: 100, clientY: 130 });
fireTimers();
assert.equal(selected, 0);
assert.equal(calls.length, 0, '스크롤하려고 움직이면 길게 누르기 진동을 취소한다');
for (const cancel of ['pointerup', 'pointercancel', 'pointerleave']) {
  pressHandlers.pointerdown(start); pressHandlers[cancel](); fireTimers();
  assert.equal(calls.length, 0);
}
pressHandlers.pointerdown(start); fireTimers();
assert.equal(selected, 1);
assert.deepEqual(calls.splice(0), [12]);
selection.active = true;
setHaptics(false);
pressHandlers.pointerdown(start); fireTimers();
assert.equal(selected, 2, '진동을 꺼도 기존 선택 동작은 유지한다');
assert.equal(calls.length, 0);
setHaptics(true);

// 플랫폼 직접 호출은 공통 함수 한 곳뿐이며 기존 확인 동작도 공통 함수를 유지한다.
const nativeCalls = readdirSync(new URL('../web/', import.meta.url)).filter((name) => name.endsWith('.js'))
  .flatMap((name) => [...readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8').matchAll(/navigator\.vibrate\s*\(/g)].map(() => name));
assert.deepEqual(nativeCalls, ['components.js']);
for (const name of ['trades', 'view-captures', 'view-asset', 'view-review']) {
  assert.match(readFileSync(new URL(`../web/${name}.js`, import.meta.url), 'utf8'), /vibrate\(15\)/);
}
assert.match(readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8'), /\.haptics-switch\s*\{[^}]*min-height:\s*44px/s);
console.log('햅틱 설정·플랫폼 예외·조작 피드백 점검 통과');
