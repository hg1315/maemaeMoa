// 계약 0.24.5: 브라우저 없이 시트 이벤트와 API 요청을 점검한다. 실제 배치·터치는 별도 화면 검증 대상이다.
// 실행: node --experimental-vm-modules tests/check_holding_baseline.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import * as format from '../web/format.js';
import * as dates from '../web/dates.js';

class Element {
  constructor(tag, props, children) {
    this.tag = tag;
    this.props = { ...props };
    this.children = children.flat(Infinity).filter((child) => child != null);
    this.events = {};
    this.value = '';
    this.id = props?.id;
    for (const [key, value] of Object.entries(props || {})) {
      if (key.startsWith('on')) this.addEventListener(key.slice(2), value);
    }
  }
  addEventListener(name, callback) { (this.events[name] ||= []).push(callback); }
  setAttribute(name, value) { this.props[name] = value; }
  focus() {}
  async emit(name) {
    for (const callback of this.events[name] || []) await callback({ preventDefault() {}, currentTarget: this });
  }
}
const find = (node, predicate) => {
  if (node instanceof Element && predicate(node)) return node;
  for (const child of node.children || []) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
};
let active;
let serial = 0;
let error;
const sent = [];
const modules = {
  './dom.js': { h: (tag, props, ...children) => new Element(tag, props, children), uid: () => `id-${++serial}` },
  './api.js': { api: { putBaseline: async (body) => { if (error) throw error; sent.push(body); return body; } } },
  './state.js': { bumpData() {} },
  './components.js': {
    openModal(dialog) { active = dialog; return () => { active = null; }; },
    vibrate() {}, focusSheetStart() {}, statusBadge() {}, toast() {}, confirmDialog: async () => true,
  },
  './format.js': format,
  './dates.js': dates,
};
const source = new SourceTextModule(readFileSync(new URL('../web/holding-baseline.js', import.meta.url), 'utf8'));
await source.link(async (specifier) => {
  const exports = modules[specifier];
  assert.ok(exports, `예상하지 않은 의존성: ${specifier}`);
  return new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  });
});
await source.evaluate();
const { openBaselineSheet, baselineCostRow, baselineRow } = source.namespace;
const field = (key) => find(active, (node) => node.props['data-field'] === key);
const input = (key) => find(field(key), (node) => node.tag === 'input');
const button = (text) => find(active, (node) => node.tag === 'button' && node.children.includes(text));
const submit = () => find(active, (node) => node.tag === 'form').emit('submit');
const type = async (key, value) => { const node = input(key); node.value = value; await node.emit('input'); };
const holding = { name: '가상종목', quantity: 3, cost: 100, avg_price: 33 };

// 홈·지도 원가 줄은 같은 시트를 원가 모드로 연다. 기존 맞추기 단추는 평균 단가 모드다.
for (const className of ['kv', 'sum-row']) {
  const row = baselineCostRow(holding, { className });
  assert.ok(row.props.class.split(' ').includes('holding-metric'), '보유·지도 원가 줄은 공통 기준선 정렬');
  await find(row, (node) => node.tag === 'button').emit('click');
  assert.equal(field('cost').hidden, false);
  assert.equal(field('avg_price').hidden, true);
  assert.equal(input('cost').value, '100');
  await submit();
  assert.equal(sent.at(-1).cost, 100);
  assert.equal('avg_price' in sent.at(-1), false);
}
await find(baselineRow(holding), (node) => node.tag === 'button').emit('click');
assert.equal(field('avg_price').hidden, false);
await button('원가(매입금액)').emit('click');
assert.equal(input('cost').value, '100', '모드 전환만으로 정확한 원가를 33 × 3으로 덮지 않는다');
await type('cost', '101');
await button('평균 단가').emit('click');
await button('원가(매입금액)').emit('click');
assert.equal(input('cost').value, '101', '모드 왕복 시 입력을 보존한다');
await type('quantity', '2');
assert.equal(find(field('cost'), (node) => node.props.role === 'status').textContent,
  '평균 단가 약 51원 · 원 단위 반올림');
await submit();
assert.equal(sent.at(-1).cost, 101);
assert.equal(sent.at(-1).quantity, 2);

// 평균 단가 모드는 기존 API 요청을 유지한다. 전환 미리보기는 소수 오차 없이 계산한다.
openBaselineSheet({ name: '가상종목' });
await type('quantity', '50');
await type('avg_price', '0.29');
assert.equal(find(field('avg_price'), (node) => node.props.role === 'status').textContent, '원가 15원');
await button('원가(매입금액)').emit('click');
assert.equal(input('cost').value, '15');
await button('평균 단가').emit('click');
await submit();
assert.equal(sent.at(-1).avg_price, 0.29);
assert.equal('cost' in sent.at(-1), false);

// 거대값·음수·0 검증과 저장 실패 뒤 재입력.
openBaselineSheet({ ...{ name: holding.name, quantity: 3, cost: 100 }, mode: 'cost' });
const count = sent.length;
for (const value of ['-1', '0', '1.5', '10000000000000', '9'.repeat(400)]) {
  await type('cost', value);
  await submit();
  assert.equal(sent.length, count);
}
await type('cost', '100');
error = { status: 400, message: '원가가 너무 큽니다.' };
await submit();
assert.equal(find(active, (node) => node.props.class === 'form-msg is-error').textContent, error.message);
error = null;
await type('quantity', '0');
await type('cost', '0');
await submit();
assert.equal(sent.at(-1).cost, 0);
assert.equal(sent.at(-1).quantity, 0);
console.log('OK: 원가 시트 진입·전환·미리보기·검증·요청 점검');
