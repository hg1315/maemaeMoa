// 시장 일지 입력 칸 숫자 읽기(web/journal.js parseSigned, 계약 F39) 단위 점검. 브라우저 없이 node로 돈다.
// 실행: node tests/check_journal_numbers.mjs (tests/test_market_journal.py가 node가 있으면 부른다)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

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
const { parseSigned, splitSign, withDirection, isDownIndex, journalGlance, withHiddenValues, confirmedEntry, parseSignedWon } = await import('../web/journal.js');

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

// 오르내림·수익/손실 고르기(0.22.2, 앱 제보 36·37): 칸 앞 부호를 떼고 방향으로 바꾼다.
assert.deepEqual(splitSign('-104.47'), { sign: -1, text: '104.47' });
assert.deepEqual(splitSign('▼2.00'), { sign: -1, text: '2.00' });
assert.deepEqual(splitSign('▲1.5'), { sign: 1, text: '1.5' });
assert.deepEqual(splitSign('+300만'), { sign: 1, text: '300만' });
assert.deepEqual(splitSign('−1.5억'), { sign: -1, text: '1.5억' });
assert.deepEqual(splitSign('104.47'), { sign: 0, text: '104.47' });
assert.deepEqual(splitSign(''), { sign: 0, text: '' });
assert.equal(withDirection(104.47, true), -104.47);
assert.equal(withDirection(2, false), 2);
assert.equal(withDirection(-2, false), 2);
assert.equal(withDirection(parseSigned('1.5억', 'won'), true), -150000000);
assert(Object.is(withDirection(0, true), 0));
assert.equal(withDirection(null, true), null);
assert(Number.isNaN(withDirection(Number.NaN, true)));
assert.equal(isDownIndex({ change: -1.5, change_pct: -0.5 }), true);
assert.equal(isDownIndex({ change: 0, change_pct: -0.5 }), true);
assert.equal(isDownIndex({ change: null, change_pct: 0.5 }), false);
assert.equal(isDownIndex({ change: 3, change_pct: null }), false);
assert.equal(isDownIndex(null), false);

// 홈 칸 요약(0.22.2, 앱 제보 38; 0.22.3): 오늘의 손익, 없으면 코스피 등락률, 그것도 없으면 전일 대비.
const g1 = journalGlance({ date: '2026-03-02', today_profit: -1200, kospi: { change: 5 } });
assert.equal(g1.date, '3. 2.(월)');
assert.deepEqual(g1.value, { text: '-1,200원', cls: 'pnl-minus' });
const g2 = journalGlance({ date: '2026-03-03', today_profit: null, kospi: { change: -4.5, change_pct: -0.3 } });
assert.deepEqual(g2.value, { text: '코스피 -0.30%', cls: 'pnl-minus' });
assert.deepEqual(journalGlance({ date: '2026-03-03', kospi: { change: -4.5 } }).value, { text: '코스피 ▼4.50', cls: 'pnl-minus' });
assert.equal(journalGlance({ date: '2026-03-04', today_profit: null, kospi: null }).value, null);
// 숨긴 값 옮겨 싣기(0.22.3, 앱 제보 39).
const shown = { kospi: { close: 100, change_pct: -0.5 }, kosdaq: { close: 50, change_pct: 1 }, today_profit: 10, total_profit: null, memo: null };
const old = {
  date: '2026-03-05',
  kospi: { close: 90, change: 2.5, change_pct: 0.4, individual: 12, foreign: -3, institution: null },
  kosdaq: { close: 40, change: -1.25, change_pct: -0.1, individual: null, foreign: 0, institution: 7 },
  assets: [{ id: 'b' }, { id: 'a' }, { nope: 1 }],
};
const merged = withHiddenValues(shown, old, { kospi: true, kosdaq: false });
assert.deepEqual(merged.kospi, { close: 100, change_pct: -0.5, change: -2.5, individual: 12, foreign: -3, institution: null });
assert.deepEqual(merged.kosdaq, { close: 50, change_pct: 1, change: 1.25, individual: null, foreign: 0, institution: 7 });
assert.deepEqual(merged.asset_ids, ['b', 'a']);
assert.equal(merged.today_profit, 10);
assert.equal(shown.kospi.change, undefined);
assert.equal(Object.is(withHiddenValues(shown, { kospi: { change: 0 } }, { kospi: true }).kospi.change, 0), true);
const fresh = withHiddenValues(shown, null, { kospi: true });
assert.deepEqual(fresh.kospi, { close: 100, change_pct: -0.5, change: null, individual: null, foreign: null, institution: null });
assert.deepEqual(fresh.asset_ids, []);

// 저장 직전 기존 일지 확인(0.22.3 검토): 확인된 날짜만 믿고, 아니면 다시 읽고, 못 읽으면 예외.
let calls = 0;
const fetchOld = async (day) => { calls += 1; return day === '2026-03-05' ? old : null; };
assert.equal(await confirmedEntry('2026-03-05', { date: '2026-03-05', entry: old }, fetchOld), old);
assert.equal(await confirmedEntry('2026-03-06', { date: '2026-03-06', entry: null }, fetchOld), null);
assert.equal(calls, 0);
assert.equal(await confirmedEntry('2026-03-05', { date: '2026-03-04', entry: null }, fetchOld), old);
assert.equal(await confirmedEntry('2026-03-05', null, fetchOld), old);
assert.equal(calls, 2);
await assert.rejects(confirmedEntry('2026-03-05', { date: '2026-03-04', entry: null }, async () => { throw new Error('offline'); }));

// 누적 수익 칸(0.22.4, 앱 제보 40): 부호를 그대로 적는다. -0은 0.
assert.equal(parseSignedWon('-1,234'), -1234);
assert.equal(parseSignedWon('1.5억'), 150000000);
assert.equal(parseSignedWon('-300만'), -3000000);
assert.equal(parseSignedWon('+12'), 12);
assert.equal(parseSignedWon('▼5'), -5);
assert.equal(Object.is(parseSignedWon('-0'), 0), true);
assert.equal(Object.is(parseSignedWon('-0만'), 0), true);
assert.equal(parseSignedWon(''), null);
assert.equal(Number.isNaN(parseSignedWon('abc')), true);
// 표시는 실현손익과 같은 규칙(formatPnl): +빨강·-파랑·0은 부호 없이. 목록·일 카드는 헤드리스 점검으로 본다.
assert.deepEqual(journalGlance({ date: '2026-03-07', today_profit: 1234 }).value, { text: '+1,234원', cls: 'pnl-plus' });
assert.deepEqual(journalGlance({ date: '2026-03-07', today_profit: -1234 }).value, { text: '-1,234원', cls: 'pnl-minus' });
assert.deepEqual(journalGlance({ date: '2026-03-07', today_profit: 0 }).value, { text: '0원', cls: 'pnl-zero' });
// 목록 순서(0.22.5, 앱 제보 41): 주소 > 기억 > 최신순. 오래된순만 주소에 싣는다.
const { journalHash, journalOrder } = await import('../web/view-journal.js');
assert.equal(journalOrder(null, null), 'desc');
assert.equal(journalOrder(null, 'asc'), 'asc');
assert.equal(journalOrder('desc', 'asc'), 'desc');
assert.equal(journalOrder('asc', 'desc'), 'asc');
assert.equal(journalOrder('up', 'sideways'), 'desc');
assert.equal(journalHash('asc'), '#/journal?order=asc');
assert.equal(journalHash('desc'), '#/journal');

// 월별 보기(앱 제보 43): 주소, 기억한 보기, 한 달 요약.
const { journalView, monthSummary } = await import('../web/view-journal.js');
assert.equal(journalHash('asc', 'month', '2031-04'), '#/journal?order=asc&view=month&month=2031-04');
assert.equal(journalHash('desc', 'month'), '#/journal?view=month');
// 목록 해 칩(앱 제보 53): 목록에서만 year를 싣고, 해 칩 차례는 순서를 따른다.
const { askedJournalYear, orderYears } = await import('../web/view-journal.js');
assert.equal(journalHash('desc', 'list', null, 2030), '#/journal?year=2030');
assert.equal(journalHash('asc', 'list', null, 2030), '#/journal?order=asc&year=2030');
assert.equal(journalHash('desc', 'month', '2031-04', 2030), '#/journal?view=month&month=2031-04');
assert.equal(askedJournalYear('2030'), 2030);
assert.equal(askedJournalYear('30'), null);
assert.equal(askedJournalYear(null), null);
assert.deepEqual(orderYears([2029, 2031, 2030, 2031], 'desc'), [2031, 2030, 2029]);
assert.deepEqual(orderYears([2031, 2029], 'asc'), [2029, 2031]);
assert.deepEqual(orderYears([], 'desc'), []);
const { yearsOf, yearText } = await import('../web/view-journal.js');
assert.deepEqual(yearsOf({ years: ['0026', '2024', '2926', 'x', 2025, '123'] }), [26, 2024, 2926]);
assert.deepEqual(yearsOf(null), []);
assert.equal(yearText(26), '0026');
assert.equal(journalHash('desc', 'list', null, askedJournalYear('0026')), '#/journal?year=0026');
assert.equal(journalHash('desc', 'list', '2031-04'), '#/journal');
assert.equal(journalView(null, null), 'list');
assert.equal(journalView(null, 'month'), 'month');
assert.equal(journalView('list', 'month'), 'list');
assert.equal(journalView('grid', 'tiles'), 'list');
// 오래된순으로 받아도 마지막 누적 수익은 가장 늦은 날짜의 값. 손익이 빈 날은 합에서 뺀다.
assert.deepEqual(
  monthSummary([
    { date: '2031-04-01', today_profit: -300, total_profit: 900 },
    { date: '2031-04-02', today_profit: null, total_profit: null },
    { date: '2031-04-03', today_profit: 500, total_profit: 1400 },
    { date: '2031-04-04', today_profit: 100, total_profit: null },
  ]),
  { count: 4, todaySum: 300, lastTotal: 1400 },
);
assert.deepEqual(monthSummary([{ date: '2031-04-02' }]), { count: 1, todaySum: null, lastTotal: null });
assert.deepEqual(monthSummary(null), { count: 0, todaySum: null, lastTotal: null });

// 캡처 읽기(0.23.0, 앱 제보 42): 보이는 칸만, 음수는 하락·손실, 누적 수익은 부호 그대로.
const { suggestToForm, mergeAssetIds } = await import('../web/journal.js');
const read = suggestToForm({
  kospi: { close: 1111.11, change: -11.11, change_pct: -1.01, individual: 12, foreign: -34, institution: 5 },
  kosdaq: { close: 222.22, change: 2.22, change_pct: 0.99, individual: -6, foreign: 7, institution: -8 },
  today_profit: -4321,
  total_profit: -76543,
  date: '2026-12-30',
  state: 'done',
});
assert.deepEqual(read.values, {
  'kospi.close': '1,111.11', 'kospi.change_pct': '1.01', 'kosdaq.close': '222.22', 'kosdaq.change_pct': '0.99',
  today_profit: '4,321', total_profit: '-76,543',
});
assert.deepEqual(read.downs, { kospi: true, today_profit: true });
assert.equal(read.date, '2026-12-30');
const none = suggestToForm({ kospi: { close: null, change_pct: null }, today_profit: null, total_profit: 0, date: '2026-02-30' });
assert.deepEqual(none.values, { total_profit: '0' });
assert.equal(none.date, null);
assert.deepEqual(suggestToForm(null), { values: {}, downs: {}, date: null });
// 새로 올린 캡처는 기존 캡처 다음에, 겹침은 하나로. 숨긴 순매수는 읽은 값이 아니라 기존 일지의 것.
assert.deepEqual(mergeAssetIds(['a', 'b'], ['c', 'a']), ['a', 'b', 'c']);
const withNew = withHiddenValues({ kospi: { close: 1, change_pct: 1 }, kosdaq: {} }, { kospi: { individual: 3 }, assets: [{ id: 'old' }] }, {}, ['new']);
assert.deepEqual(withNew.asset_ids, ['old', 'new']);
assert.equal(withNew.kospi.individual, 3);
assert.equal(withNew.kosdaq.individual, null);

// 월별 투자수익(앱 제보 44): 달 글자 고르기, 금액 칸 글자, 해별 묶음.
const { normalizeMonth, amountText, groupByYear } = await import('../web/view-monthly.js');
assert.equal(normalizeMonth('2031.3'), '2031-03');
assert.equal(normalizeMonth('2031년 11월'), '2031-11');
assert.equal(normalizeMonth('2031-13'), null);
assert.equal(normalizeMonth(''), null);
assert.equal(amountText(-1234567), '-1,234,567');
assert.equal(amountText(0), '0');
assert.equal(amountText(-0), '0');
assert.equal(amountText(null), '');
const years = groupByYear([
  { month: '2031-02', amount: 500 },
  { month: '2031-01', amount: -200 },
  { month: '2030-12', amount: 100 },
  { month: 'bad' },
]);
assert.deepEqual(years.map((g) => [g.year, g.amount, g.count]), [[2031, 300, 2], [2030, 100, 1]]);

// 해 고르기·순서(앱 제보 50): 주소 > 기억 > 최신순, 달과 해의 차례, 기본 해는 가장 늦은 해.
const { monthlyOrder, monthlyHash, orderedYears, pickYear } = await import('../web/view-monthly.js');
assert.equal(monthlyOrder(null, null), 'desc');
assert.equal(monthlyOrder(null, 'asc'), 'asc');
assert.equal(monthlyOrder('desc', 'asc'), 'desc');
assert.equal(monthlyOrder('up', 'sideways'), 'desc');
assert.equal(monthlyHash('desc'), '#/monthly');
assert.equal(monthlyHash('asc'), '#/monthly?order=asc');
assert.equal(monthlyHash('asc', 2030), '#/monthly?order=asc&year=2030');
const mixed = [
  { month: '2030-11', amount: 1 },
  { month: '2031-02', amount: 2 },
  { month: '2030-03', amount: 3 },
  { month: '2031-01', amount: 4 },
];
const desc = orderedYears(mixed, 'desc');
assert.deepEqual(desc.map((g) => [g.year, g.items.map((i) => i.month)]), [[2031, ['2031-02', '2031-01']], [2030, ['2030-11', '2030-03']]]);
const asc = orderedYears(mixed, 'asc');
assert.deepEqual(asc.map((g) => [g.year, g.items.map((i) => i.month), g.amount]), [[2030, ['2030-03', '2030-11'], 4], [2031, ['2031-01', '2031-02'], 6]]);
assert.equal(pickYear(asc, null), 2031);
assert.equal(pickYear(desc, '2030'), 2030);
assert.equal(pickYear(desc, '2029'), 2031);
assert.equal(pickYear(desc, 'abc'), 2031);
assert.equal(pickYear(orderedYears([{ month: '2030-05', amount: 0 }], 'asc'), null), 2030);
assert.equal(pickYear([], null), null);
assert.deepEqual(orderedYears([], 'desc'), []);
// 눌러서 고치기(앱 제보 59): 카드 안 썸네일 링크·› 단추를 누른 것은 카드 몫이 아니다(› 단추와 카드 클릭이 두 번 열지 않음).
const { inOwnControl } = await import('../web/components.js');
const node = (sel, parent) => ({ parentElement: parent, matches: (s) => !!sel && s.split(',').some((x) => x.trim() === sel) });
const card = node(null, null);
const thumb = node('a[href]', card);
const img = node(null, thumb);
const value = node(null, node(null, card));
assert.equal(inOwnControl(img, card), true);
assert.equal(inOwnControl(thumb, card), true);
assert.equal(inOwnControl(value, card), false);
assert.equal(inOwnControl(card, card), false);
assert.equal(inOwnControl(node('button', card), card), true);
// 증권사 기준으로 맞추기(앱 제보 58): 수량은 0 이상 정수, 평균 단가는 소수 둘째 자리까지.
const { parseBaselineQuantity, parseBaselinePrice, parseBaselineCost, baselinePreview } = await import('../web/holding-baseline.js');
assert.equal(parseBaselineQuantity(' 1,200 '), 1200);
assert.equal(parseBaselineQuantity('0'), 0);
assert.equal(parseBaselineQuantity(''), null);
assert.ok(Number.isNaN(parseBaselineQuantity('1.5')));
assert.ok(Number.isNaN(parseBaselineQuantity('-3')));
assert.equal(parseBaselinePrice('35,210.5원'), 35210.5);
assert.equal(parseBaselinePrice('12.34'), 12.34);
assert.equal(parseBaselinePrice(' '), null);
assert.ok(Number.isNaN(parseBaselinePrice('1.234')));
assert.ok(Number.isNaN(parseBaselinePrice('-1')));
// 원가(앱 제보 66)는 원 단위 정수만 입력한다.
assert.equal(parseBaselineCost('1,234원'), 1234);
assert.equal(parseBaselineCost('0'), 0);
assert.equal(parseBaselineCost(''), null);
for (const text of ['1.5', '-1', '글자', '1e3']) assert.ok(Number.isNaN(parseBaselineCost(text)));
assert.deepEqual(baselinePreview(3, 100, 'cost'), { avgPrice: 33, inputPrice: 33.33 });
assert.deepEqual(baselinePreview(2, 1, 'cost'), { avgPrice: 1, inputPrice: 0.5 });
assert.deepEqual(baselinePreview(50, 0.29, 'avg_price'), { cost: 15 });
assert.equal(baselinePreview(0, 0, 'cost'), null);
assert.equal(baselinePreview(3, null, 'cost'), null);
assert.equal(baselinePreview(1, 10 ** 13, 'cost'), null);
// 가로 밀기(앱 제보 60): 왼쪽으로 밀면 다음, 짧게 밀면 제자리, 빠르게 튕기면 넘기고, 못 가는 쪽은 제자리·1/3만 따라감.
const { swipeOutcome, swipeDrag } = await import('../web/components.js');
assert.equal(swipeOutcome(-80, 400, 360), 1);
assert.equal(swipeOutcome(80, 400, 360), -1);
assert.equal(swipeOutcome(-40, 400, 360), 0);
assert.equal(swipeOutcome(-70, 400, 400), 0, '너비 18%(72px)에 못 미침');
assert.equal(swipeOutcome(-30, 40, 360), 1, '짧아도 빠르면 넘김');
assert.equal(swipeOutcome(-20, 10, 360), 0, '24px 미만은 빨라도 제자리');
assert.equal(swipeOutcome(-120, 400, 360, { canNext: false }), 0);
assert.equal(swipeOutcome(120, 400, 360, { canPrev: false }), 0);
assert.equal(swipeOutcome(120, 400, 360, { canNext: false }), -1);
assert.equal(swipeDrag(-60, { canNext: false }), -20);
assert.equal(swipeDrag(-60, {}), -60);
assert.equal(swipeDrag(60, { canPrev: false }), 20);

// 달력 날짜 색(앱 제보 62): 공휴일 표와 일·토 색.
const { dayTone, dayToneClass, holidayName } = await import('../web/holidays.js');
assert.equal(holidayName('2026-02-17'), '설날');
assert.equal(holidayName('2026-02-16'), '설날 연휴');
assert.equal(holidayName('2026-09-25'), '추석');
assert.equal(holidayName('2026-03-02'), '대체공휴일', '3·1절이 일요일인 2026년');
assert.equal(holidayName('2026-05-25'), '대체공휴일', '부처님오신날이 일요일인 2026년');
assert.equal(holidayName('2026-10-05'), '대체공휴일', '개천절이 토요일인 2026년');
assert.equal(holidayName('2026-05-01'), '노동절');
assert.equal(holidayName('2026-07-17'), '제헌절');
assert.equal(holidayName('2025-06-03'), '대통령 선거일');
assert.equal(holidayName('2025-01-27'), '임시공휴일');
assert.equal(holidayName('2025-05-05'), '어린이날·부처님오신날');
assert.equal(holidayName('2024-10-01'), '국군의 날(임시공휴일)');
assert.equal(holidayName('2017-10-03'), '개천절·추석 연휴');
assert.equal(holidayName('2025-05-01'), null, '2025년 근로자의 날은 관공서 공휴일 아님');
assert.equal(holidayName('2026-12-10'), null);
assert.equal(holidayName('2030-01-01'), null, '표 밖의 해는 공휴일 없음');
assert.equal(dayTone('2026-09-25'), 'holiday', '금요일 추석');
assert.equal(dayTone('2026-09-26'), 'holiday', '토요일이어도 공휴일이면 빨강');
assert.equal(dayTone('2026-12-13'), 'sun');
assert.equal(dayTone('2026-12-12'), 'sat');
assert.equal(dayTone('2026-12-10'), null);
assert.equal(dayTone('2030-01-05'), 'sat', '표 밖의 해도 토요일 색');
assert.equal(dayTone('2030-01-01'), null, '표 밖의 해 신정은 평일 색');
assert.equal(dayTone('2026-13-01'), null);
assert.equal(dayToneClass('2026-12-25'), 'is-holiday');

// 0.27.2: 모든 종목 첫 글자 표시는 공통 노랑 토큰을 사용하고 두 테마의 글자 대비는 4.5:1 이상이다.
{
  const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  const rule = css.match(/\.instrument-avatar\s*\{([^}]+)\}/)[1];
  assert.match(rule, /background:\s*var\(--instrument-avatar-bg\)/);
  assert.match(rule, /color:\s*var\(--instrument-avatar-ink\)/);
  const blocks = [
    css.match(/:root\s*\{([^}]+)\}/)[1],
    css.match(/:root:not\(\[data-theme="light"\]\)\s*\{([^}]+)\}/)[1],
    css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/)[1],
  ];
  const luminance = (rgb) => rgb.map((v) => {
    const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (const block of blocks) {
    const rgb = (name) => block.match(new RegExp(`--instrument-avatar-${name}:\\s*#([0-9a-f]{6})`, 'i'))[1]
      .match(/../g).map((hex) => parseInt(hex, 16));
    const bg = rgb('bg'), ink = rgb('ink');
    assert.ok(bg[0] >= bg[1] && bg[1] > bg[2], '배경은 노랑 계열');
    const a = luminance(bg), b = luminance(ink);
    assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, '종목 글자 대비');
  }
  for (const name of ['view-instruments', 'view-dashboard']) {
    const source = readFileSync(new URL(`../web/${name}.js`, import.meta.url), 'utf8');
    assert.ok(source.includes('instrument-avatar'), `${name}: 같은 공통 클래스`);
  }
  // 0.28.4: 모든 선택 칩은 공통 노랑·검정 토큰을 쓰며 목록/월별 토글은 기존 파랑을 유지한다.
  const chipRule = css.match(/\.chip-btn\[aria-pressed="true"\],\s*\.chip-btn\[aria-current="page"\]\s*\{([^}]+)\}/)?.[1];
  assert.ok(chipRule, '선택 칩 두 상태의 공통 규칙');
  assert.match(chipRule, /background:\s*var\(--chip-selected-bg\)/);
  assert.match(chipRule, /color:\s*var\(--chip-selected-ink\)/);
  assert.match(css, /\.chip-btn:is\([^}]+\.chip-count\s*\{\s*color: var\(--chip-selected-ink\)/);
  assert.match(css, /\.toggle-btn\[aria-pressed="true"\]\s*\{\s*background: var\(--accent-soft\);\s*color: var\(--accent\)/);
  assert.match(css, /:focus-visible\s*\{\s*outline: 2px solid var\(--accent\);\s*outline-offset: 2px/);
  for (const block of blocks) {
    const rgb = (part) => block.match(new RegExp(`--chip-selected-${part}:\\s*#([0-9a-f]{6})`, 'i'))[1]
      .match(/../g).map((hex) => parseInt(hex, 16));
    const bg = rgb('bg'), ink = rgb('ink');
    assert.ok(bg[0] > bg[1] && bg[1] > bg[2] && bg[2] < 160, '흰 칩과 구분되는 노랑');
    assert.ok(ink.every((v) => v < 32), '검정 계열 글씨');
    const a = luminance(bg), b = luminance(ink);
    assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, '선택 칩 글자 대비');
  }
}
assert.equal(dayToneClass('2026-12-09'), null);
// 상태 표시 공통(앱 제보 63·64): statusBadge는 중립 회색 배지 한 모양, 덧붙인 클래스·속성은 살린다.
{
  const { statusBadge } = await import('../web/components.js');
  const savedCreate = document.createElement;
  const savedText = document.createTextNode;
  globalThis.Node = globalThis.Node || class {};
  document.createTextNode = (text) => ({ text });
  document.createElement = (tag) => ({ tag, className: '', attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(k) { this.kids.push(k); }, addEventListener: noop });
  try {
    const plain = statusBadge('자동 인식');
    assert.equal(plain.tag, 'span');
    assert.equal(plain.className, 'badge badge-status');
    assert.equal(plain.kids[0].text, '자동 인식');
    const extra = statusBadge('증권사 기준 맞춤 (2026-12-10)', { class: 'baseline-badge-text', title: '맞춤' });
    assert.equal(extra.className, 'badge badge-status baseline-badge-text');
    assert.equal(extra.attrs.title, '맞춤');
    assert.equal(extra.attrs.class, undefined);
  } finally {
    document.createElement = savedCreate;
    document.createTextNode = savedText;
  }
}
// 계약 0.24.8: 공통 배당금·이자 행은 아바타와 중복되는 종류 배지만 제거한다.
{
  const { dividendRow } = await import('../web/dividends.js');
  const saved = { create: document.createElement, text: document.createTextNode };
  class Text extends Node {
    constructor(text) { super(); this.textContent = String(text); }
  }
  class Element extends Node {
    constructor(tag) { super(); this.tag = tag; this.className = ''; this.attrs = {}; this.kids = []; this.events = {}; }
    setAttribute(key, value) { this.attrs[key] = value; }
    appendChild(child) { this.kids.push(child); }
    addEventListener(name, fn) { this.events[name] = fn; }
    get textContent() { return this.kids.map((child) => child.textContent).join(''); }
  }
  const all = (node) => [node, ...(node.kids || []).flatMap(all)];
  const hasClass = (node, cls) => node.className?.split(' ').includes(cls);
  document.createElement = (tag) => new Element(tag);
  document.createTextNode = (text) => new Text(text);
  try {
    for (const kind of ['interest', 'dividend', undefined]) {
      for (const showDate of [true, false]) {
        for (const showInstrument of [true, false]) {
          for (const editable of [true, false]) {
            const interest = kind === 'interest';
            const item = { id: 'row-check', kind, instrument: interest ? 'CMA' : '가상종목', date: '2026-01-05', quantity: 2, amount: 100, note: '시험용 메모' };
            let edited;
            const row = dividendRow(item, { showDate, showInstrument, ...(editable ? { onEdit: (value) => { edited = value; } } : {}) });
            const nodes = all(row);
            const avatars = nodes.filter((node) => hasClass(node, 'trade-avatar'));
            assert.equal(avatars.length, 1);
            assert.equal(avatars[0].textContent, interest ? '이자' : '배당');
            assert.equal(avatars[0].attrs['aria-hidden'], 'true');
            assert.equal(nodes.some((node) => hasClass(node, 'kind-tag') || hasClass(node, 'badge-int')), false, '중복 종류 알약 없음');
            const title = nodes.find((node) => hasClass(node, 'trade-inst'));
            assert.equal(title.textContent, showInstrument || interest ? item.instrument : '2주');
            assert.equal(nodes.find((node) => hasClass(node, 'trade-amount')).textContent, '100원');
            assert.ok(nodes.some((node) => hasClass(node, 'income') && hasClass(node, 'pnl-plus')), '기존 금액 색 유지');
            assert.equal(nodes.find((node) => hasClass(node, 'trade-amount-sub')).textContent, interest ? '받은 이자' : '받은 배당금');
            assert.equal(nodes.find((node) => hasClass(node, 'trade-note')).textContent, item.note);
            assert.equal(row.textContent.includes('2026-01-05 (월)'), showDate);
            const main = nodes.find((node) => hasClass(node, 'trade-main'));
            assert.equal(main.tag, editable ? 'button' : 'div');
            if (editable) {
              assert.equal(main.attrs.type, 'button');
              main.events.click();
              assert.equal(edited, item, '수정 진입 유지');
            }
          }
        }
      }
    }
  } finally {
    document.createElement = saved.create;
    document.createTextNode = saved.text;
  }
}
// 홈 보유 매수금액(앱 제보 65): 지도 항목의 보유 원가를 ETF·개별주로 나눠 더한다. 수량 0·없는 종목은 뺀다.
{
  const { categoryCostTotals } = await import('../web/view-holdings.js');
  const sums = categoryCostTotals([
    { name: '가', category: 'etf', quantity: 3, cost: 300 },
    { name: '나', category: 'etf', quantity: 2, cost: 250 },
    { name: '다', category: 'stock', quantity: 5, cost: 1000 },
    { name: '라', category: 'stock', quantity: 0, cost: 0 },
    { name: '마', category: 'stock', quantity: null, cost: null },
    { name: '바', category: 'stock', quantity: 1, cost: null },
  ]);
  assert.deepEqual(sums.etf, { cost: 550, count: 2, unknown: 0 });
  assert.deepEqual(sums.stock, { cost: 1000, count: 2, unknown: 1 }, '원가 모르는 보유 종목은 빼고 센다');
  assert.deepEqual(sums.total, { cost: 1550, count: 4, unknown: 1 });
  const etfOnly = categoryCostTotals([{ category: 'etf', quantity: 1, cost: 100 }]);
  assert.deepEqual(etfOnly.stock, { cost: null, count: 0, unknown: 0 }, '보유 없는 구분은 비어 있음(화면은 0원)');
  assert.deepEqual(categoryCostTotals([{ category: 'stock', quantity: 2, cost: null }]).total, { cost: null, count: 1, unknown: 1 });
  assert.equal(categoryCostTotals([]), null, '보유 없음은 카드 숨김');
  assert.equal(categoryCostTotals([{ category: 'stock', quantity: 0, cost: 0 }]), null, '모두 정리된 종목이면 숨김');
  assert.equal(categoryCostTotals([{ quantity: 1, cost: 100 }]), null, '구분 없는 옛 서버 응답이면 숨김');
  assert.equal(categoryCostTotals(undefined), null);
  const exact = categoryCostTotals([{ category: 'stock', quantity: 3, avg_price: 33, cost: 100 },
    { category: 'etf', quantity: 3, avg_price: 34, cost: 101 }]);
  assert.equal(exact.stock.cost, 100, '평균 단가 표시값 33 × 3으로 원가를 역산하지 않는다');
  assert.equal(exact.etf.cost, 101);
  assert.equal(exact.total.cost, 201, '홈 합계는 입력한 원가를 그대로 더한다');
}
// 확인 안내(앱 제보 65): 홈에서 거래 내역으로 옮긴 글.
{
  const { reviewNoticeText } = await import('../web/view-trades.js');
  assert.equal(reviewNoticeText(0, 0), null);
  assert.equal(reviewNoticeText(0, 2), '값이 다른 같은 날 거래 2건을 확인해 주세요.');
  assert.equal(reviewNoticeText(1200, 0), '자동 인식 등 확인 전 거래 1,200건이 합계에 들어 있습니다.');
  assert.equal(reviewNoticeText(3, 1), '자동 인식 등 확인 전 거래 3건이 합계에 들어 있습니다. 값이 다른 같은 날 거래 1건을 확인해 주세요.');
}
// 계약 0.24.6: 홈 보유 카드에는 이동 글씨 없이, 카드 전체의 기본 링크와 접근성 이름이 남는다.
// 실제 카드 생성 함수를 격리 실행한다. API·DOM만 대체하며 금융 값은 화면에 표시하지 않는다.
{
  const { h } = await import('../web/dom.js');
  const { makePressable } = await import('../web/components.js');
  const { categoryCostTotals } = await import('../web/view-holdings.js');
  const { formatWon, groupDigits, isNum, NONE } = await import('../web/format.js');
  const source = readFileSync(new URL('../web/view-dashboard.js', import.meta.url), 'utf8');
  const start = source.indexOf('function holdingCostCard(');
  assert.ok(start >= 0, '홈 보유 카드 진입점');
  const end = source.indexOf('\n/**', start);
  assert.ok(end > start);
  const saved = { create: document.createElement, text: document.createTextNode, selection: window.getSelection };
  class Text extends Node {
    constructor(text) { super(); this.textContent = text; }
  }
  class Element extends Node {
    constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.kids = []; this.events = {}; this.className = ''; }
    get classList() {
      return { add: (cls) => { this.className += ` ${cls}`; }, contains: (cls) => this.className.split(' ').includes(cls) };
    }
    setAttribute(key, value) { this.attrs[key] = value; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(value) { if (value) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    appendChild(child) { child.parentElement = this; this.kids.push(child); }
    replaceChildren(...children) { this.kids = []; for (const child of children) this.appendChild(child); }
    addEventListener(name, fn) { (this.events[name] ||= []).push(fn); }
    matches() { return this.tag === 'a' && 'href' in this.attrs; }
    get textContent() { return this.kids.map((child) => child.textContent).join(''); }
  }
  const all = (node) => [node, ...(node.kids || []).flatMap(all)];
  let selection = '';
  let response = { items: [{ name: '가상종목', category: 'stock', quantity: 3, cost: 100 }] };
  let fail = false;
  const queries = [];
  document.createElement = (tag) => new Element(tag);
  document.createTextNode = (text) => new Text(text);
  window.getSelection = () => selection;
  try {
    const cardFactory = runInNewContext(`${source.slice(start, end)}; holdingCostCard`, {
      h, makePressable, categoryCostTotals, formatWon, groupDigits, isNum, NONE, location,
      getInstrumentMap: async (query) => { queries.push(query); if (fail) throw new Error('조회 실패'); return response; },
    });
    for (const scope of ['all', 'confirmed']) {
      const href = `#/home?view=holdings&period=m&month=2026-01${scope === 'confirmed' ? '&scope=confirmed' : ''}`;
      const card = cardFactory(scope, href);
      assert.equal(card.hidden, true, '응답 전에는 숨김');
      await new Promise(setImmediate);
      assert.equal(card.hidden, false);
      assert.equal(queries.at(-1).scope, scope);
      const nodes = all(card);
      const title = nodes.find((node) => node.tag === 'h2');
      assert.equal(title.textContent, '보유 매수금액');
      assert.equal(card.attrs['aria-labelledby'], title.attrs.id);
      assert.ok(card.textContent.includes('ETF 매수금액 합계'));
      assert.ok(card.textContent.includes('개별주 매수금액 합계'));
      assert.ok(!/보유 추정|›/.test(card.textContent), '보이는 이동 글씨·화살표 없음');
      const links = nodes.filter((node) => node.tag === 'a');
      assert.equal(links.length, 1, '키보드 진입점은 하나');
      const link = links[0];
      assert.equal(link.attrs.href, href, '기간·집계 범위를 유지한 기본 링크');
      assert.equal(link.attrs['aria-label'], '보유 추정 보기');
      assert.equal(link.textContent, '');
      assert.equal(link.hidden, false);
      assert.equal(link.attrs['aria-hidden'], undefined);
      assert.equal(link.attrs.tabindex, undefined, '기본 링크의 Tab·Enter 동작 유지');
      assert.ok(link.classList.contains('hold-cost-link'));
      location.hash = '#/home';
      for (const onClick of card.events.click) onClick({ target: title });
      assert.equal(location.hash, href, '카드 본문 클릭은 공통 도우미로 이동');
      selection = '선택한 글';
      location.hash = '#/home';
      for (const onClick of card.events.click) onClick({ target: title });
      assert.equal(location.hash, '#/home', '글 선택은 공통 도우미의 기존 동작 유지');
      selection = '';
      for (const onClick of card.events.click) onClick({ target: link });
      assert.equal(location.hash, '#/home', '기본 링크 클릭을 공통 도우미가 중복 처리하지 않음');
    }
    for (const items of [[], [{ quantity: 1, cost: 100 }]]) {
      response = { items };
      const card = cardFactory('all', '#/home?view=holdings');
      await new Promise(setImmediate);
      assert.equal(card.hidden, true, '보유 없음·구분 없는 옛 서버는 카드 숨김');
    }
    fail = true;
    const card = cardFactory('all', '#/home?view=holdings');
    await new Promise(setImmediate);
    assert.equal(card.hidden, true, '조회 실패는 카드 숨김');
    const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
    const block = css.match(/\.hold-cost-link\s*\{([^}]+)\}/)?.[1] || '';
    assert.match(css, /\.hold-cost\s*\{[^}]*position:\s*relative/);
    assert.match(block, /position:\s*absolute/);
    assert.match(block, /inset:\s*0/);
    assert.match(block, /min-width:\s*44px/);
    assert.match(block, /min-height:\s*44px/);
    assert.doesNotMatch(block, /display:\s*none|visibility:\s*hidden|pointer-events:\s*none/);
    assert.match(css, /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
  } finally {
    document.createElement = saved.create;
    document.createTextNode = saved.text;
    window.getSelection = saved.selection;
  }
}
console.log('OK');
