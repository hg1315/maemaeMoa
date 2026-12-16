// 계약 0.28.1·0.28.2: 행·칸 전체 누름·장식 화살표 제거·내부 단추 격리·키보드·밀기 뒤 클릭 차단·진동 설정.
// node --experimental-vm-modules tests/check_holdings_navigation.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule, runInNewContext } from 'node:vm';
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
  get firstElementChild() { return this.children.find((node) => node instanceof Element); }
  setAttribute(key, value) { this.props[key] = String(value); }
  addEventListener(name, fn, options) { (this.events[name] ||= []).push({ fn, capture: options === true }); }
  getAttribute(key) { return this.props[key] ?? null; }
  getBoundingClientRect() { return { width: 320 }; }
  contains(target) { for (let n = target; n; n = n.parentElement) if (n === this) return true; return false; }
  append(...children) { this.children.push(...children); for (const child of children) if (child instanceof Element) child.parentElement = this; }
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
    if (!event.defaultPrevented && this.tag === 'button' &&
        ((name === 'keydown' && event.key === 'Enter') || (name === 'keyup' && event.key === ' '))) this.emit('click');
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

// 홈 요약의 각 칸은 제목·여백에서도 기존 링크를 연다. 목적지가 다른 칸들을 한 카드로 묶지 않는다.
const dashboard = readFileSync(new URL('../web/view-dashboard.js', import.meta.url), 'utf8');
const stats = readFileSync(new URL('../web/view-stats.js', import.meta.url), 'utf8');
const tableSource = readFileSync(new URL('../web/table.js', import.meta.url), 'utf8');
const fn = (source, name) => source.match(new RegExp(`^(?:export )?function ${name}\\([^]*?^\\}`, 'm'))[0].replace(/^export /, '');
let journalItems = [], monthlyItems = [], failure = false;
const api = {
  listJournal: async () => { if (failure) throw Error('연결 실패'); return { items: journalItems }; },
  listMonthly: async () => { if (failure) throw Error('연결 실패'); return { items: monthlyItems }; },
};
const sandbox = { h, api, makeLinkPressable, ...format, ...dates, location: {}, uid: () => 'home-total',
  currentMonth: () => '2026-01', dividendsHash: ({ month, year, kind }) => `#/dividends?month=${month || ''}&year=${year || ''}&kind=${kind || ''}`,
  journalGlance: () => ({ date: '1. 2.(금)', value: { cls: 'is-plus', text: '+10원' } }),
  openJournalDialog: () => actions.push('일지 입력'), icon: () => h('svg'),
  formatMonth: (month) => month, incomeNode: (n) => h('span', {}, format.formatWon(n)), pnlNode: (n) => h('span', {}, format.formatPnl(n).text),
  totalYears: async () => [], yearRange: (year) => ({ from: `${year}-01-01`, to: `${year}-12-31` }),
  getDashboard: async () => ({ totals: {} }), instrumentHash: (name) => `#/instruments/${encodeURIComponent(name)}`,
  tradesHash: () => '#/trades?no_instrument=1',
};
const names = ['num', 'dividendsLink', 'dividendRowCard', 'journalTile', 'monthlyTile', 'journalLink', 'totalReturn', 'totalReturnTile', 'summaryCard', 'instrumentRow', 'dateRow', 'capturesRow'];
runInNewContext(`${names.map((name) => fn(dashboard, name)).join('\n')}\n${fn(stats, 'tradeLink')}\n${fn(tableSource, 'dataTable')}\nthis.cells = { ${[...names, 'tradeLink', 'dataTable'].join(', ')} };`, sandbox);
const cells = sandbox.cells;
// 계약 0.28.3: 서버 건수로 줄을 생략하고 서버 수익률을 공통 퍼센트 표시로만 붙인다.
const daily = (patch = {}) => ({ date: '2026-01-02', trades: 2, buy_count: 1, sell_count: 1,
  buy_amount: 120, sell_amount: 279000, realized_pnl: 10060, return_rate: 0.0374, ...patch });
const classHas = (node, cls) => node.props.class?.split(' ').includes(cls);
for (const [patch, expectedAmounts, expectedPnl] of [
  [{}, ['매수120원', '매도279,000원'], '+10,060원 (3.74%)'],
  [{ sell_count: 0, sell_amount: null, realized_pnl: null, return_rate: null }, ['매수120원'], ''],
  [{ buy_count: 0 }, ['매도279,000원'], '+10,060원 (3.74%)'],
  [{ buy_count: 0, sell_count: 0 }, [], ''],
  [{ buy_amount: null, sell_amount: null, realized_pnl: null, return_rate: null }, ['매수—', '매도—'], '—'],
  [{ return_rate: null }, ['매수120원', '매도279,000원'], '+10,060원'],
  [{ realized_pnl: -10, return_rate: -0.1 }, ['매수120원', '매도279,000원'], '-10원 (-10.00%)'],
  [{ realized_pnl: 0, return_rate: 0, sell_amount: 0 }, ['매수120원', '매도0원'], '0원 (0.00%)'],
  [{ sell_amount: 100, realized_pnl: 10, return_rate: 0.4321 }, ['매수120원', '매도100원'], '+10원 (43.21%)'],
]) {
  const row = cells.dateRow(daily(patch));
  assert.deepEqual(all(row).filter((node) => classHas(node, 'dash-date-amount')).map((node) => node.textContent), expectedAmounts);
  const pnl = all(row).find((node) => classHas(node, 'dash-date-pnl'));
  assert.equal(pnl?.textContent || '', expectedPnl);
  assert.equal(row.children[1].textContent, '거래 2건');
  assert.equal(row.children[2].props.class, 'dash-date-amounts', '거래 수 아래에 매수·매도 각각 독립 줄');
  assert.ok(!row.textContent.includes('›'));
  assert.equal(row.props.href, '#/calendar?date=2026-01-02');
  for (const key of ['Enter', ' ']) {
    visits.length = 0; row.emit('keydown', { key }); assert.deepEqual(visits, ['#/calendar?date=2026-01-02']);
  }
}
assert.match(fn(dashboard, 'dateRow'), /formatPercent\(d\.return_rate, 2\)/);
const totals = { trades: 7, instruments: 1, buy_count: 4, sell_count: 3, realized_pnl: 10, dividend_amount: 20, dividends: 2, interest_amount: 3, interest: 1 };
const tick = () => new Promise(setImmediate);
const summary = cells.summaryCard(totals, '#/trades?from=2026-01-01&status=confirmed', { key: 'm', month: '2026-01' }, 'confirmed');
await tick();
const tiles = all(summary).filter((node) => node.props.class?.split(' ').includes('is-link-pressable'));
assert.equal(tiles.length, 5, '거래·배당금·이자·시장 일지·월별 투자수익만 이동 칸');
const destinations = ['#/trades?from=2026-01-01&status=confirmed', '#/dividends?month=2026-01&year=&kind=dividend', '#/dividends?month=2026-01&year=&kind=interest', null, '#/monthly'];
for (const [index, tile] of tiles.entries()) {
  const control = all(tile).find((node) => node.tag === 'a' || node.tag === 'button');
  assert.ok(control.props['aria-label'], '금액·날짜 링크도 목적지를 읽을 수 있음');
  assert.ok(!tile.textContent.includes('›'));
  visits.length = 0; vibrations.length = 0; actions.length = 0;
  tile.children[0].emit('click');
  assert.deepEqual(visits, destinations[index] ? [destinations[index]] : []);
  assert.deepEqual(actions, destinations[index] ? [] : ['일지 입력']);
  assert.deepEqual(vibrations, [12]);
  visits.length = 0; vibrations.length = 0; actions.length = 0;
  control.emit('keydown', { key: ' ' }); control.emit('keyup', { key: ' ' });
  assert.deepEqual(visits, destinations[index] ? [destinations[index]] : []);
  assert.deepEqual(actions, destinations[index] ? [] : ['일지 입력']); assert.deepEqual(vibrations, [12]);
}
// 총수익 기간은 별도 조작으로 남고 이동하지 않는다.
visits.length = 0; vibrations.length = 0;
const select = all(summary).find((node) => node.tag === 'select'); select.emit('click'); select.emit('change');
assert.equal(visits.length, 0); assert.equal(vibrations.length, 0);
assert.equal(all(summary).filter((node) => node.tag === 'div' && node.props.class === 'sum-row').length, 3, '매수·매도 금액·종목 수에는 새 목적지 없음');

journalItems = [{ date: '2026-01-02' }]; monthlyItems = [{ month: '2026-01', amount: 10 }];
for (const [tile, hash] of [[cells.journalTile(), '#/journal'], [cells.monthlyTile(), '#/monthly']]) {
  await tick(); visits.length = 0; tile.children[0].emit('click'); assert.deepEqual(visits, [hash]);
}
failure = true;
for (const tile of [cells.journalTile(), cells.monthlyTile()]) { await tick(); assert.equal(tile.props.hidden, true, '조회 실패 칸은 숨김 유지'); }

// 이미 전체 링크인 홈 줄도 같은 helper를 쓰고 Space에서 재귀·중복 이동하지 않는다.
const rows = [cells.dividendRowCard(totals, { key: 'all' }).firstElementChild, ...cells.journalLink().children,
  cells.capturesRow({ total: 2 }).firstElementChild, cells.instrumentRow({ name: '가상종목' }, {}), cells.dateRow({ date: '2026-01-02' }),
  cells.tradeLink('최고 거래', { date: '2026-01-02', realized_pnl: 10 })];
for (const row of rows) {
  visits.length = 0; vibrations.length = 0; row.emit('click');
  assert.deepEqual(visits, [row.props.href]); assert.deepEqual(vibrations, [12]);
  visits.length = 0; vibrations.length = 0; row.emit('keydown', { key: ' ' });
  assert.deepEqual(visits, [row.props.href]); assert.deepEqual(vibrations, [12]);
}
// 통계 종목 표는 첫 칸만 이동한다. 다른 화면의 표는 opt-in 없이 기존 의미·동작을 유지한다.
const table = cells.dataTable({ columns: [{ label: '종목', pressable: true, cell: () => h('a', { href: '#/instruments/test', class: 'cell-link' }, '연습 종목') }, { label: '수치', cell: () => '—' }], rows: [{}] });
visits.length = 0;
const th = all(table).find((node) => node.props.scope === 'row'); th.emit('click');
assert.deepEqual(visits, ['#/instruments/test']);
visits.length = 0; all(table).find((node) => node.tag === 'td').emit('click'); assert.equal(visits.length, 0);
assert.match(stats, /label: '종목',\s*pressable: true/);
assert.doesNotMatch(dashboard, /›|icon\('chevron'/);
const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
assert.match(css, /\.row-chevron,\s*\.nav-chevron,\s*\.cell-link::after\s*\{\s*display: none/);
assert.doesNotMatch(css, /\.dashboard \.cell-link::after/, '화면별 예외 대신 앱 전체의 공통 규칙');
assert.match(css, /\.is-pressable\.is-link-pressable:active[^}]*background-color:\s*var\(--fill-strong\)/);
assert.match(css, /\.is-link-pressable:has\(\.pressable-link:focus-visible\)[^}]*outline:\s*2px solid var\(--accent\)/);
// 월별 투자수익·시장 일지의 화살표 단추는 이름 있는 기본 동작으로 바꾸고, 초점은 행 전체에 보인다.
const componentsSource = readFileSync(new URL('../web/components.js', import.meta.url), 'utf8');
const monthlySource = readFileSync(new URL('../web/view-monthly.js', import.meta.url), 'utf8');
const journalSource = readFileSync(new URL('../web/journal.js', import.meta.url), 'utf8');
const datesSource = readFileSync(new URL('../web/view-dates.js', import.meta.url), 'utf8');
sandbox.journalBody = (entry) => h('p', {}, entry.memo);
runInNewContext(`${fn(componentsSource, 'pressAction')}\n${fn(monthlySource, 'monthRow')}\n${fn(journalSource, 'journalCard')}\n${fn(datesSource, 'sumRow')}\nthis.moreCells = { monthRow, journalCard, sumRow };`, sandbox);
for (const row of [sandbox.moreCells.monthRow({ month: '2026-01', amount: 10, memo: '연습 메모' }, () => actions.push('수익 수정')),
  sandbox.moreCells.journalCard({ date: '2026-01-02', memo: '연습 메모' }, { onEdit: () => actions.push('일지 수정') })]) {
  assert.equal(row.tag, 'li'); assert.ok(!row.textContent.includes('›'));
  const primary = all(row).find((node) => node.tag === 'button');
  assert.ok(primary.props['aria-label']); assert.match(primary.props.class, /visually-hidden/);
  for (const target of [row, all(row).find((node) => node.tag === 'p') || row]) {
    actions.length = 0; target.emit('click'); assert.equal(actions.length, 1);
  }
  for (const key of ['Enter', ' ']) {
    actions.length = 0; primary.emit('keydown', { key }); primary.emit('keyup', { key }); assert.equal(actions.length, 1);
  }
}
const calendarIncome = sandbox.moreCells.sumRow('배당금', h('a', { href: '#/dividends' }, '연습 금액'));
visits.length = 0; calendarIncome.children[0].emit('click'); assert.deepEqual(visits, ['#/dividends']);
assert.match(readFileSync(new URL('../web/period-step.js', import.meta.url), 'utf8'), /'다음 달' : '다음 해', '›'/);
assert.match(css, /\.filters-summary::after\s*\{[^}]*border-bottom:/, '펼침 기능 아이콘 유지');
assert.match(css, /\.dash-date-money\s*\{[^}]*text-align: right;[^}]*font-variant-numeric: tabular-nums/);
assert.match(css, /\.dash-date-amount\s*\{[^}]*grid-template-columns: auto minmax\(0, 1fr\)/);
console.log('OK: 홈·월별 투자수익·일지·달력 칸 전체 누름·앱 공통 화살표 숨김·키보드·내부 조작·밀기 차단');
console.log('OK: 날짜별 매수·매도 분리·0건 생략·매도 없음 손익 숨김·서버 수익률 표시·금액 정렬');
