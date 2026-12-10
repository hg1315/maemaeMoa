// 계약 0.24.7: 종목 없는 거래 안내의 날짜·거르기·실패 처리. 실행: node tests/check_excluded_trades.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class Text {
  constructor(text) { this.textContent = String(text); }
}
class Element extends Text {
  constructor(tag) { super(''); this.tag = tag; this.attrs = {}; this.kids = []; this.className = ''; }
  setAttribute(key, value) { this.attrs[key] = value; }
  appendChild(child) { this.kids.push(child); }
  replaceChildren(...children) { this.kids = children.map((child) => child instanceof Text ? child : new Text(child)); }
  addEventListener() {}
  get textContent() { return this.kids?.map((child) => child.textContent).join('') || ''; }
  set textContent(text) { this.kids = [new Text(text)]; }
}
const noop = () => {};
Object.assign(globalThis, {
  Node: Text, window: globalThis, addEventListener: noop,
  localStorage: { getItem: () => null, setItem: noop },
  sessionStorage: { getItem: () => null, setItem: noop },
  location: { hash: '', href: 'http://127.0.0.1/', origin: 'http://127.0.0.1' },
  document: {
    addEventListener: noop, querySelector: () => null, getElementById: () => null,
    documentElement: { getAttribute: () => null, setAttribute: noop },
    createElement: (tag) => new Element(tag), createTextNode: (text) => new Text(text),
  },
});
const { api } = await import('../web/api.js');
const { excludedTradesNote } = await import('../web/excluded-trades.js');
const queries = [];
let response;
let reject;
api.listTrades = (query) => {
  queries.push(query);
  return new Promise((resolve, fail) => { response = resolve; reject = fail; });
};
const settle = () => new Promise(setImmediate);
const dates = (link) => link.kids[1];
const values = ['2026-01-09', '2026-01-08', '2026-01-08', '2026-01-07', '2026-01-05'];

assert.equal(excludedTradesNote(0), null);
assert.equal(excludedTradesNote(null), null);
assert.equal(queries.length, 0, '제외 없음이면 추가 조회 없음');
const note = excludedTradesNote(7);
assert.equal(note.tag, 'a');
assert.equal(note.attrs.href, '#/trades?no_instrument=1');
assert.deepEqual(queries.at(-1), { no_instrument: 1, limit: 5 });
assert.match(note.textContent, /종목이 적히지 않은 거래 7건은 보유 계산에서 뺐습니다/);
assert.match(dates(note).textContent, /불러오는 중/);
response({ items: values.map((date) => ({ date })) });
await settle();
assert.equal(dates(note).kids.length, 6);
assert.equal(dates(note).kids[0].textContent.trim(), '2026-01-09 (금)');
assert.equal(dates(note).kids[1].textContent.trim(), '2026-01-08 (목)');
assert.equal(dates(note).kids[2].textContent.trim(), '2026-01-08 (목)', '같은 날 거래도 각각 표시');
assert.equal(dates(note).kids.at(-1).textContent, '외 2건');
assert.equal(dates(note).attrs['aria-live'], 'polite');
assert.equal(note.attrs['aria-hidden'], undefined);
assert.equal(note.attrs.tabindex, undefined, '기본 링크의 키보드 이동 유지');

const confirmed = excludedTradesNote(5, { scope: 'confirmed' });
assert.deepEqual(queries.at(-1), { no_instrument: 1, status: 'confirmed', limit: 5 });
assert.equal(confirmed.attrs.href, '#/trades?no_instrument=1&status=confirmed');
response({ items: [...values, '2026-01-04'].map((date) => ({ date })) });
await settle();
assert.equal(dates(confirmed).kids.filter((child) => child instanceof Element).length, 5, '최대 5건');
assert.doesNotMatch(dates(confirmed).textContent, /외 \d+건/);

const map = excludedTradesNote(1, { context: 'map', from: '2026-01-01', to: '2026-01-31', scope: 'confirmed' });
assert.deepEqual(queries.at(-1), { no_instrument: 1, from: '2026-01-01', to: '2026-01-31', status: 'confirmed', limit: 5 });
assert.equal(map.attrs.href, '#/trades?from=2026-01-01&to=2026-01-31&no_instrument=1&status=confirmed');
assert.match(map.textContent, /지도에 넣지 않았습니다/);
response({ items: [{ date: '2026-01-05' }] });
await settle();
assert.equal(dates(map).textContent.trim(), '2026-01-05 (월)');

for (const result of [{ items: [] }, { items: [{ date: '2026-02-30' }, { date: '<script>' }, null] }, null]) {
  const empty = excludedTradesNote(1);
  response(result);
  await settle();
  assert.equal(dates(empty).textContent, '거래 내역에서 날짜를 확인하세요.');
  assert.equal(empty.attrs.href, '#/trades?no_instrument=1');
}
const failed = excludedTradesNote(2);
reject(new Error('시험용 조회 실패'));
await settle();
assert.match(dates(failed).textContent, /불러오지 못했습니다/);
assert.match(failed.textContent, /거래 2건/);
assert.equal(failed.attrs.href, '#/trades?no_instrument=1');

// 같은 도우미·정렬 규칙을 두 화면이 함께 쓰며 서비스 워커에도 새 파일이 포함된다.
for (const file of ['view-holdings.js', 'view-map.js']) {
  const source = readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
  assert.match(source, /import \{ excludedTradesNote \} from '\.\/excluded-trades\.js'/);
  assert.match(source, /excludedTradesNote\(excluded,/);
  assert.match(source, /class: '(kv|sum-row) holding-metric'/);
}
const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
assert.match(css, /\.holding-metric\s*\{[^}]*align-items:\s*baseline/);
assert.match(css, /\.holding-metric > dd\s*\{[^}]*min-height:\s*44px/);
assert.match(css, /\.holding-metric \.baseline-cost-open\s*\{[^}]*align-items:\s*baseline/);
assert.match(css, /\.excluded-trades-note\s*\{[^}]*min-height:\s*44px/);
assert.match(readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8'), /'\/static\/excluded-trades.js'/);
console.log('OK: 제외 거래 날짜·조건·이동·실패 처리·공통 기준선 정렬');
