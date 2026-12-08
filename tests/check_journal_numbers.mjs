// 시장 일지 입력 칸 숫자 읽기(web/journal.js parseSigned, 계약 F39) 단위 점검. 브라우저 없이 node로 돈다.
// 실행: node tests/check_journal_numbers.mjs (tests/test_market_journal.py가 node가 있으면 부른다)
import assert from 'node:assert/strict';

// journal.js가 불러오는 모듈이 읽는 브라우저 전역의 최소 흉내.
const noop = () => {};
const store = { getItem: () => null, setItem: noop, removeItem: noop };
Object.assign(globalThis, {
  window: globalThis,
  localStorage: store,
  sessionStorage: store,
  addEventListener: noop,
  location: { hash: '', href: 'http://127.0.0.1/', origin: 'http://127.0.0.1' },
  document: { addEventListener: noop, documentElement: { getAttribute: () => null, setAttribute: noop }, querySelector: () => null, getElementById: () => null },
});
const { parseSigned } = await import('../web/journal.js');

// 수익(원 칸): 억 ×10^8, 만 ×10^4, 원은 그대로. 소수 억도 정확히.
assert.equal(parseSigned('3억', 'won'), 300000000);
assert.equal(parseSigned('1.5억', 'won'), 150000000);
assert.equal(parseSigned('-2억원', 'won'), -200000000);
assert.equal(parseSigned('1.1억', 'won'), 110000000);
assert.equal(parseSigned('+1,234만원', 'won'), 12340000);
assert.equal(parseSigned('300만', 'won'), 3000000);
assert.equal(parseSigned('-12,345원', 'won'), -12345);
assert.equal(parseSigned('987654', 'won'), 987654);
assert.equal(parseSigned('0.123456789억', 'won'), 12345678.9);
assert(Number.isNaN(parseSigned('3%', 'won')));
assert(Number.isNaN(parseSigned('억', 'won')));

// 순매수(억원 칸): 억·억원은 떼기만 한다.
assert.equal(parseSigned('-1,234억', 'investor'), -1234);
assert.equal(parseSigned('+56억원', 'investor'), 56);
assert.equal(parseSigned('78', 'investor'), 78);
assert(Number.isNaN(parseSigned('5원', 'investor')));

// 지수 칸: %·p, ▲·▼.
assert.equal(parseSigned('+1.23%', 'index'), 1.23);
assert.equal(parseSigned('▼4.5p', 'index'), -4.5);
assert.equal(parseSigned('1,234.56'), 1234.56);
assert(Number.isNaN(parseSigned('3억', 'index')));

assert.equal(parseSigned('  ', 'won'), null);
console.log('OK');
