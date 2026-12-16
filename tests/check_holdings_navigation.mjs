// 계약 0.28.1: 보유 카드 본문 이동·내부 단추 격리·키보드·밀기 뒤 클릭 차단·설정에 따른 진동.
// node --experimental-vm-modules tests/check_holdings_navigation.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import * as dates from '../web/dates.js';
import * as format from '../web/format.js';

const noop = () => {};
let selection = '', haptics = 'on';
const vibrations = [], visits = [], actions = [];
Object.assign(globalThis, {
  window: globalThis, innerWidth: 360, addEventListener: noop,
  getSelection: () => selection, matchMedia: () => ({ matches: true }),
  localStorage: { getItem: () => haptics }, document: { querySelector: () => null },
  getComputedStyle: () => ({ overflowX: 'visible' }),
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { vibrate: (pattern) => vibrations.push(pattern) } });
const { makeLinkPressable, attachSegmentSwipe } = await import('../web/components.js');

class Element {
  constructor(tag, props = {}, children = []) {
    this.tag = tag; this.props = { ...props }; this.children = children.flat(Infinity).filter((v) => v != null);
    this.events = {}; this.parentElement = null; this.isConnected = true; this.clientWidth = 320;
    this.style = { removeProperty: noop };
    this.classList = { add: (cls) => { this.props.class = `${this.props.class || ''} ${cls}`; }, remove: noop };
    for (const child of this.children) if (child instanceof Element) child.parentElement = this;
    for (const [key, value] of Object.entries(props)) if (key.startsWith('on')) this.addEventListener(key.slice(2), value);
  }
  get textContent() { return this.text ?? this.children.map((v) => v instanceof Element ? v.textContent : String(v)).join(''); }
  set textContent(value) { this.text = value; }
  addEventListener(name, fn, options) { (this.events[name] ||= []).push({ fn, capture: options === true }); }
  getAttribute(key) { return this.props[key] ?? null; }
  getBoundingClientRect() { return { width: 320 }; }
  contains(target) { for (let n = target; n; n = n.parentElement) if (n === this) return true; return false; }
  replaceChildren(...children) { this.children = children; for (const child of children) child.parentElement = this; }
  matches(selector) { return selector.split(',').some((part) => {
    part = part.trim();
    if (part === 'a[href]') return this.tag === 'a' && Boolean(this.props.href);
    if (part.startsWith('.')) return (this.props.class || '').split(' ').includes(part.slice(1));
    if (part === '[role="button"]' || part === '[role="link"]') return part.includes(`"${this.props.role}"`);
    return this.tag === part;
  }); }
  closest(selector) { for (let n = this; n; n = n.parentElement) if (n.matches(selector)) return n; return null; }
  emit(name, patch = {}) {
    const event = { target: this, button: 0, isTrusted: true, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...patch };
    const chain = []; for (let n = this; n; n = n.parentElement) chain.push(n);
    for (const capture of [true, false]) {
      for (const node of capture ? [...chain].reverse() : chain) {
        for (const listener of node.events[name] || []) if (listener.capture === capture) listener.fn(event);
        if (event.stopped) return event;
      }
    }
    if (!event.defaultPrevented && this.tag === 'a') {
      if (name === 'click') visits.push(this.props.href);
      else if (name === 'keydown' && event.key === 'Enter') this.emit('click');
    }
    return event;
  }
  click() { this.emit('click', { isTrusted: false }); }
}
const h = (tag, props, ...children) => new Element(tag, props || {}, children);
const all = (node) => [node, ...node.children.filter((n) => n instanceof Element).flatMap(all)];
const button = (action) => h('button', { onclick: () => actions.push(action) }, h('span', {}, action));
const fixture = (name, quantity) => ({ name, quantity, cost: 120, avg_price: 60, buy_quantity: 2, sell_quantity: 0,
  first_date: '2026-01-02', last_date: '2026-01-02', complete: true });
const modules = {
  './dom.js': { h }, './components.js': { makeLinkPressable },
  './state.js': { getHoldings: async () => ({ items: [fixture('가상종목', 2), fixture('연습 ETF', 0)], excluded: {} }) },
  './holding-baseline.js': { baselineCostRow: () => h('div', {}, button('수정')),
    baselineRow: () => h('div', {}, button('맞춤 지우기'), button('증권사 기준으로 맞추기')) },
  './format.js': format, './dates.js': dates,
  './view-instruments.js': { instrumentHash: (name) => `#/instruments/${encodeURIComponent(name)}` },
  './excluded-trades.js': { excludedTradesNote: noop },
};
const source = new SourceTextModule(readFileSync(new URL('../web/view-holdings.js', import.meta.url), 'utf8'));
await source.link(async (specifier) => {
  const exports = modules[specifier]; assert.ok(exports, specifier);
  return new SyntheticModule(Object.keys(exports), function () { for (const [key, value] of Object.entries(exports)) this.setExport(key, value); });
});
await source.evaluate();
const body = h('div');
let view = 'holdings';
attachSegmentSwipe(body, { keys: ['summary', 'stats', 'holdings'], getValue: () => view, onChange: (next) => view = next });
await source.namespace.renderHoldings({ body, rangeText: {}, scope: 'all', ctx: {}, scopeHash: () => '#/home', emptyAll: () => h('div') });
const cards = all(body).filter((node) => node.tag === 'li' && node.props.class?.split(' ').includes('hold'));
assert.equal(cards.length, 2, '보유 중·정리된 종목 모두 공통 카드');
for (const [index, card] of cards.entries()) {
  assert.equal(card.props.role, undefined, '목록 항목 의미 유지');
  assert.equal(card.props.tabindex, undefined, 'Tab 진입점 중복 없음');
  const links = all(card).filter((node) => node.tag === 'a'); assert.equal(links.length, 1);
  const link = links[0]; assert.equal(link.textContent, index ? '연습 ETF' : '가상종목');
  assert.equal(link.props.href, `#/instruments/${encodeURIComponent(link.textContent)}`);
  const text = all(card).find((node) => node.tag === 'dt');
  for (const target of [card, text, link]) {
    visits.length = 0; vibrations.length = 0; target.emit('click');
    assert.deepEqual(visits, [link.props.href]); assert.deepEqual(vibrations, [12], '한 번만 진동');
  }
  for (const key of ['Enter', ' ']) {
    visits.length = 0; vibrations.length = 0; link.emit('keydown', { key });
    assert.deepEqual(visits, [link.props.href]); assert.deepEqual(vibrations, [12]);
  }
  visits.length = 0; vibrations.length = 0;
  assert.equal(link.emit('keydown', { key: ' ', repeat: true }).defaultPrevented, true);
  assert.equal(visits.length, 0); assert.equal(vibrations.length, 0);
  for (const action of all(card).filter((node) => node.tag === 'button')) {
    visits.length = 0; vibrations.length = 0; actions.length = 0;
    const event = action.children[0].emit('click');
    assert.deepEqual(actions, [action.textContent]); assert.equal(event.stopped, true);
    assert.equal(visits.length, 0); assert.equal(vibrations.length, 0);
    // 안쪽 단추의 Space·Enter를 카드가 가로채지 않는다.
    assert.equal(action.emit('keydown', { key: ' ' }).defaultPrevented, false);
  }
  visits.length = 0; vibrations.length = 0;
  selection = '선택한 글'; text.emit('click'); selection = '';
  text.emit('click', { ctrlKey: true }); text.emit('click', { button: 1 }); text.emit('click', { defaultPrevented: true });
  assert.equal(visits.length, 0); assert.equal(vibrations.length, 0);
  haptics = 'off'; text.emit('click'); assert.deepEqual(visits, [link.props.href]); assert.equal(vibrations.length, 0); haptics = 'on';

  // 홈 밀기 캡처 단계가 카드·기본 링크·내부 단추보다 먼저 생성 클릭을 막는다.
  const point = (x, time) => ({ pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: x, clientY: 200, timeStamp: time, target: text });
  for (const target of [text, link, all(card).find((node) => node.tag === 'button')]) {
    view = 'stats';
    body.emit('pointerdown', point(180, 0)); body.emit('pointermove', point(90, 100)); body.emit('pointerup', point(90, 200));
    assert.equal(view, 'holdings', '보기 전환 뒤 생성 클릭도 차단');
    visits.length = 0; vibrations.length = 0; actions.length = 0;
    assert.equal(target.emit('click').defaultPrevented, true);
    assert.equal(visits.length, 0); assert.equal(vibrations.length, 0); assert.equal(actions.length, 0);
  }
  body.emit('pointerdown', point(180, 300)); body.emit('pointerup', point(180, 350));
  text.emit('click'); assert.deepEqual(visits, [link.props.href], '밀기 다음의 새 누르기는 정상');
}
const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
assert.match(css, /\.is-pressable\.is-link-pressable:active[^}]*background-color:\s*var\(--fill-strong\)/);
assert.match(css, /\.is-link-pressable:has\(\.pressable-link:focus-visible\)[^}]*outline:\s*2px solid var\(--accent\)/);
console.log('OK: 보유·정리 카드 전체 이동·내부 단추 전파 차단·Enter/Space·진동 설정·밀기 뒤 클릭 차단');
