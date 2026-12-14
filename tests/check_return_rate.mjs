// 계약 0.26.0: 공통 손익 표시·정확한 반올림·수익률 입력 보조·저장 필드.
// 실행: node --experimental-vm-modules tests/check_return_rate.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import * as format from '../web/format.js';
import * as dates from '../web/dates.js';

assert.deepEqual(format.pnlWithRate(120, 0.12), { text: '+120원 (+12.00%)', cls: 'pnl-plus' });
assert.deepEqual(format.pnlWithRate(-120, -0.12), { text: '-120원 (-12.00%)', cls: 'pnl-minus' });
assert.equal(format.pnlWithRate(0, 0).text, '0원 (0.00%)');
assert.equal(format.pnlWithRate(null, 0.12).text, '—');
assert.equal(format.pnlWithRate(120, null).text, '+120원');
assert.equal(format.pnlWithRate(120, undefined).text, '+120원');
for (const [amount, pnl, expected] of [[120, 20, 0.2], [80, -20, -0.2], [100, 0, 0], [0, -20, -1],
  [33, 1, 0.0313], [31, -1, -0.0313], [20, 20, null], [10, 20, null], [null, 10, null], [100, null, null]]) {
  assert.equal(format.tradeReturnRate(amount, pnl), expected);
}
for (const [amount, percent, expected] of [[120, '20', 20], [80, '-20', -20], [100, '0', 0],
  [3, '20', 1], [2, '-20', -1], [201, '.5', 1], [201, '+.5', 1], [120, '20.', 20], [9999999999999, '100', 5000000000000],
  [null, '20', null], [0, '20', null], [100, '-100', null], [100, '-101', null],
  [100, '숫자 아님', null], [100, '', null], [100, '1.1234567', null], [1, '999999999', null],
  [9999999999999, '-99.99', null]]) {
  assert.equal(format.pnlFromRate(amount, percent), expected, `${amount}, ${percent}`);
}

class Element {
  constructor(tag, props = {}, children = []) {
    this.tag = tag; this.props = { ...props }; this.children = children.flat(Infinity).filter((v) => v != null);
    this.value = props?.value ?? ''; this.id = props?.id; this.events = {}; this.hidden = Boolean(props?.hidden);
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(' '), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter((n) => !names.includes(n)).join(' '); },
      toggle: (name, force) => { if (force) this.classList.add(name); else this.classList.remove(name); },
    };
    for (const [key, value] of Object.entries(props || {})) if (key.startsWith('on')) this.addEventListener(key.slice(2), value);
  }
  get className() { return this.props.class || ''; }
  set className(value) { this.props.class = value; }
  get textContent() { return this.text ?? this.children.map((c) => c instanceof Element ? c.textContent : String(c)).join(''); }
  set textContent(value) { this.text = value; }
  setAttribute(name, value) { this.props[name] = String(value); }
  getAttribute(name) { return this.props[name] ?? null; }
  removeAttribute(name) { delete this.props[name]; }
  matches(selector) { return selector.split(',').some((s) => s.trim().startsWith('.') ? this.className.split(' ').includes(s.trim().slice(1)) : this.tag === s.trim()); }
  querySelector(selector) { return find(this, (node) => node !== this && node.matches(selector)); }
  addEventListener(name, callback) { (this.events[name] ||= []).push(callback); }
  async emit(name) { for (const callback of this.events[name] || []) await callback({ preventDefault() {}, currentTarget: this }); }
  dispatchEvent(event) { for (const callback of this.events[event.type] || []) callback(event); }
  focus() {} scrollIntoView() {} setSelectionRange() {}
}
function find(node, predicate) {
  if (!(node instanceof Element)) return null;
  if (predicate(node)) return node;
  for (const child of node.children) { const found = find(child, predicate); if (found) return found; }
  return null;
}
const h = (tag, props, ...children) => new Element(tag, props, children);
let active, serial = 0;
const sent = [];
const modules = {
  './dom.js': { h, uid: () => `id-${++serial}` },
  './api.js': { api: {
    createTrade: async (body) => { sent.push(body); return body; },
    patchTrade: async (_id, body) => { sent.push(body); return body; },
  } },
  './state.js': { bumpData() {}, getHoldings: async () => ({ items: [] }) },
  './components.js': {
    openModal(dialog) { active = dialog; return () => { active = null; }; },
    focusSheetStart() {}, statusBadge: (text) => h('span', null, text), toast() {}, vibrate() {},
    confirmDialog: async () => true, navigate() {}, instrumentPickerButton: () => h('button'),
    listEditor: () => ({ el: h('div', null, h('input'), h('p', { class: 'field-msg' })),
      values: () => [], pending: () => false, commitPending: () => true }),
  },
  './format.js': format, './dates.js': dates,
};
const source = new SourceTextModule(readFileSync(new URL('../web/trades.js', import.meta.url), 'utf8'));
await source.link(async (specifier) => {
  const exports = modules[specifier]; assert.ok(exports, specifier);
  return new SyntheticModule(Object.keys(exports), function () { for (const [key, value] of Object.entries(exports)) this.setExport(key, value); });
});
const nativeTimer = globalThis.setTimeout;
globalThis.setTimeout = () => 1; // 보유 추정 조회는 이 계약 시험의 대상이 아니다.
try {
  await source.evaluate();
  const { openTradeDialog, tradeBody, pnlNode } = source.namespace;
  assert.equal(pnlNode(20, '', 0.2).textContent, '+20원 (+20.00%)');
  assert.equal(tradeBody({ side: 'sell', realized_pnl: 20, return_rate: 0.2, amount: 120 }).end.textContent.includes('(+20.00%)'), true);
  assert.equal(tradeBody({ side: 'buy', realized_pnl: null, return_rate: null, amount: 120 }).end.textContent.includes('%'), false);
  const field = (key) => find(active, (n) => n.props['data-field'] === key);
  const input = (key) => field(key).querySelector('input');
  const preview = () => find(active, (n) => n.className.includes('pnl-rate-preview'));
  const set = async (key, value) => { input(key).value = value; await input(key).emit('input'); };

  openTradeDialog({ defaults: { side: 'sell', date: '2026-01-05' } });
  const form = find(active, (n) => n.tag === 'form');
  await set('amount', '120'); await set('pnl', '20');
  assert.equal(preview().textContent, '+20원 (+20.00%)');
  await set('rate', '-20');
  assert.equal(input('pnl').value, '30'); // 120 × -0.2 / 0.8 = -30
  assert.equal(field('pnl').querySelector('select').value, 'minus');
  assert.equal(preview().textContent, '-30원 (-20.00%)');
  await set('amount', '80');
  assert.equal(input('pnl').value, '20');
  await set('pnl', '10');
  assert.equal(input('rate').value, '');
  assert.equal(preview().textContent, '-10원 (-11.11%)');
  const oldValue = input('pnl').value;
  for (const value of ['-100', '-101', '숫자 아님']) {
    await set('rate', value); assert.equal(input('pnl').value, oldValue);
    await form.emit('submit'); assert.equal(sent.length, 0, '잘못된 수익률은 기존 손익을 그대로 저장하지 않는다');
    assert.equal(input('rate').getAttribute('aria-invalid'), 'true');
  }
  await set('rate', '20');
  const sign = field('pnl').querySelector('select'); sign.value = 'minus'; await sign.emit('change');
  assert.equal(input('rate').value, '');
  await set('rate', '20');
  await form.emit('submit');
  assert.equal(sent[0].realized_pnl, 13); // 80 × .2 / 1.2 = 13.333…
  assert.equal(sent[0].amount, 80);
  assert.equal('return_rate' in sent[0], false);
  assert.equal('rate' in sent[0], false);

  openTradeDialog({ defaults: { side: 'sell', date: '2026-01-05' } });
  await set('rate', '20');
  await find(active, (n) => n.tag === 'form').emit('submit');
  assert.equal(sent.length, 1, '금액 없는 수익률 입력은 저장하지 않는다');
  await set('amount', '0');
  await find(active, (n) => n.tag === 'form').emit('submit');
  assert.equal(sent.length, 1, '0원으로 수익률을 역산하지 않는다');
  await set('amount', '120');
  assert.equal(input('pnl').value, '20', '금액을 나중에 넣어도 수익률을 적용한다');
  await set('rate', '');
  assert.equal(input('pnl').value, '20', '보조칸만 비우면 기존 손익은 보존한다');

  openTradeDialog({ trade: { id: 'synthetic', side: 'sell', date: '2026-01-05', amount: 120, realized_pnl: 20, tags: [] } });
  assert.equal(preview().textContent, '+20원 (+20.00%)');
  await set('rate', '50');
  await find(active, (n) => n.tag === 'form').emit('submit');
  assert.deepEqual(JSON.parse(JSON.stringify(sent[1])), { realized_pnl: 40 });
  openTradeDialog({ defaults: { side: 'buy' } });
  assert.equal(field('rate').hidden, true);
  assert.equal(preview().hidden, true);

  // #75 검토 P2: 매수 상태에서 금액을 바꾼 뒤 매도로 복귀해도 보조 수익률과 손익이 일치한다.
  for (const [rate, expected, sign, text] of [
    ['20', 40, 'plus', '+40원 (+20.00%)'], ['-20', -60, 'minus', '-60원 (-20.00%)'],
  ]) {
    openTradeDialog({ defaults: { side: 'sell', date: '2026-01-05' } });
    await set('amount', '120'); await set('rate', rate);
    await find(active, (n) => n.matches('.side-pick-buy')).emit('click');
    await set('amount', '240');
    await find(active, (n) => n.matches('.side-pick-sell')).emit('click');
    assert.equal(input('rate').value, rate);
    assert.equal(input('pnl').value, String(Math.abs(expected)), '매도 복귀 시 최신 금액으로 손익을 다시 채운다');
    assert.equal(field('pnl').querySelector('select').value, sign);
    assert.equal(preview().textContent, text);
    await find(active, (n) => n.tag === 'form').emit('submit');
    assert.equal(sent.at(-1).amount, 240);
    assert.equal(sent.at(-1).realized_pnl, expected, '저장도 재계산한 손익을 사용한다');
    assert.equal('return_rate' in sent.at(-1), false);
  }
} finally { globalThis.setTimeout = nativeTimer; }

for (const file of ['view-review', 'view-map', 'view-instruments', 'view-stats', 'view-dashboard']) {
  assert.match(readFileSync(new URL(`../web/${file}.js`, import.meta.url), 'utf8'), /pnlNode\([^\n]+return_rate\)/, `${file}: 같은 공통 표시`);
}
console.log('OK: 손익·수익률 표시, 정확한 반올림, 입력 보조, 실시간 갱신·검증·저장 필드');
