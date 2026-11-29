// F12 날짜 기억 회귀(Claude 검증): 계약 F12의 2026-11-30 보강(마지막으로 보던 날짜에 자동 최근일·빈 달 대체일·명시적 날짜 링크 포함,
// 첫 진입의 오늘이 월별 기억을 덮지 않음, 조회 중·실패 날짜는 저장하지 않음)과 명시적 로그아웃 정리, 서비스 워커 v21.
// 기대 날짜는 합성 명세(tests/f12_calendar_fixture.json)와 계약에서만 정한다. 공개 DOM·네트워크·이 기기 저장소만 쓴다.
// 실행 슬롯에서만: node tests/check_f12_memory.mjs <Git 밖 manifest.json> --run
// 쓰기는 합성 로그인, ①의 임시 기록 1건(2026-05-31) 추가와 원복 삭제, 마지막 로그아웃만 연다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const spec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'f12_calendar_fixture.json'), 'utf8'));
assert(process.argv.length === 4 && process.argv[3] === '--run', '실행 슬롯 필요: node tests/check_f12_memory.mjs <합성 manifest.json> --run');
const manifest = JSON.parse(readFileSync(resolve(process.argv[2]), 'utf8'));
assert(manifest.synthetic === true && manifest.fixture_id === spec.fixture_id, '새 F12 합성 fixture만 허용합니다.');
const origin = new URL(manifest.base);
assert(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && /^877[1-9]$/.test(origin.port) && origin.pathname === '/',
  '별도 127.0.0.1:8771~8779 시험 출처가 필요합니다.');
const BASE = origin.origin;
assert(manifest.account?.username?.startsWith('f12-test'), '합성 시험 계정이 필요합니다.');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

// 이 실행이 더하는 임시 거래(지어낸 값). 명세의 빈 달 2026년 8월에 넣고 9월로 옮긴 뒤 지운다.
const TEMP_TRADE = { instrument: 'F12 임시 거래종목', quantity: '1', price: '10', amount: '10', date: '2026-08-15', moved: '2026-09-20' };

const work = mkdtempSync(join(tmpdir(), 'moa-f12-edge-'));
const profile = join(work, 'profile');
const output = mkdtempSync(join(tmpdir(), 'moa-f12-memory-results-'));
const report = { contract: spec.contract_commit, fixture_id: spec.fixture_id, base: BASE, status: '실행 중', checks: [], errors: [],
  blocked_writes: [], allowed_writes: [], exceptions: 0, notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 9000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { const value = await action(); if (value) return value; await pause(80); }
  throw new Error(message);
}
class CDP {
  constructor(socket) {
    this.ws = socket; this.next = 0; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener('message', ({ data }) => {
      const event = JSON.parse(data);
      if (event.id) {
        const pending = this.pending.get(event.id); if (!pending) return;
        this.pending.delete(event.id); clearTimeout(pending.timer);
        if (event.error) pending.reject(new Error(`CDP 오류: ${event.error.code}`)); else pending.resolve(event.result);
      } else for (const callback of this.listeners.get(event.method) || []) {
        Promise.resolve().then(() => callback(event.params)).catch(() => report.errors.push('CDP 이벤트 처리 실패'));
      }
    });
  }
  on(method, callback) { const list = this.listeners.get(method) || []; list.push(callback); this.listeners.set(method, list); }
  send(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error(`CDP 시간 초과: ${method}`)); }, 12000);
      this.pending.set(id, { resolve: ok, reject: fail, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert(!result.exceptionDetails, '페이지 평가 실패'); return result.result.value;
  }
  async call(node, fn, args = []) {
    const { object } = await this.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
    try {
      const result = await this.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn,
        arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
      assert(!result.exceptionDetails, '공개 DOM 조회 실패'); return result.result.value;
    } finally { await this.send('Runtime.releaseObject', { objectId: object.objectId }); }
  }
}
let edge, cdp, exited = false;
let writes = null;          // 지금 열어 둔 쓰기: [{method, path(정규식)}]
let acceptDialog = false;
const name = (n) => n.name?.value || '';
const controlRoles = ['button', 'tab', 'radio'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function matches(roles, pattern, within = null) {
  const all = (await cdp.send('Accessibility.getFullAXTree')).nodes;
  const result = [];
  for (const node of all) if (!node.ignored && node.backendDOMNodeId && roles.includes(node.role?.value) && pattern.test(name(node))) {
    const visible = await cdp.call(node, `function(scope){const r=this.getBoundingClientRect(),s=getComputedStyle(this);
      if(!(r.width>0&&r.height>0&&s.visibility!=='hidden'&&!this.closest('[inert],[aria-hidden="true"]')))return false;
      return !scope||!!this.closest('[role=dialog],dialog');}`, [within === 'dialog']);
    if (visible) result.push(node);
  }
  return result;
}
async function find(roles, pattern, required = true, within = null) {
  const nodes = await matches(roles, pattern, within);
  assert(nodes.length <= 1, `접근성 요소 모호: ${pattern}`);
  if (required) assert(nodes.length === 1, `접근성 요소 없음: ${pattern}`);
  return nodes[0];
}
async function press(node) {
  await cdp.call(node, 'function(){this.scrollIntoView({block:"center",behavior:"instant"});this.focus();}');
  const point = await cdp.call(node, `function(){const r=this.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
}
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval('document.getAnimations().every(a=>a.playState!=="running"||a.effect?.getTiming().iterations===Infinity)'), '전환 애니메이션 미종료');
}
async function reload() {
  const originTime = async () => { try { return await cdp.eval('performance.timeOrigin'); } catch { return null; } };
  const before = await originTime();
  await cdp.send('Page.reload', { ignoreCache: true });
  await until(async () => { const now = await originTime(); if (now === null || now === before) return false;
    try { return await cdp.eval('document.readyState==="complete"'); } catch { return false; } }, '다시 읽기 미완료', 15000);
}
async function navigate(path = '/#/calendar') {
  await cdp.send('Page.navigate', { url: new URL(path, BASE).href });
  await until(() => cdp.eval('document.readyState==="complete"'), '페이지 로드 실패');
  await until(() => find(controlRoles, /^일$/, false), '달력의 일/월/년 전환 없음'); await settle();
}
async function screenshot(file) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, `${file}.png`), Buffer.from(data, 'base64'));
}
async function api(path) {
  return cdp.eval(`fetch(${JSON.stringify(path)}).then(async r=>{if(!r.ok)throw Error('시험 API 조회 실패');return r.json();})`);
}
async function readState() { return { photos: await api('/api/assets?limit=200'), trades: await api('/api/trades?limit=500') }; }
async function check(label, action) {
  const began = performance.now();
  try { await action(); report.checks.push({ name: label, result: '통과', ms: Math.round(performance.now() - began) }); }
  catch (error) {
    report.checks.push({ name: label, result: '실패', reason: error.message });
    await screenshot(`failure-${report.checks.length}`).catch(() => {});
  }
}
async function unit(value) { await press(await find(controlRoles, new RegExp(`^${value}$`))); await settle(); }
// 접근성 트리의 pressed·selected 값은 tristate 문자열("true")이다. DOM의 aria-pressed·aria-selected·aria-current도 함께 본다.
const ON = (p, names) => names.includes(p.name) && (p.value?.value === true || p.value?.value === 'true');
async function isOn(node) {
  return node.properties?.some((p) => ON(p, ['selected', 'pressed', 'current'])) || /선택됨/.test(name(node)) ||
    await cdp.call(node, 'function(){return this.matches("[aria-selected=true],[aria-pressed=true],[aria-current=date],[aria-current=true]");}');
}
async function pressed(label) {
  return isOn(await find(controlRoles, new RegExp(`^${label}$`)));
}
const monthPattern = (year, month) => new RegExp(`^(?:${year}년\\s*)?${month}월(?:$|,)`);
const yearPattern = (year) => new RegExp(`^${year}년(?:$|,)`);
async function period(value, month = null) {
  return until(() => find(['button', 'link', 'gridcell'], month === null ? yearPattern(value) : monthPattern(value, month), false), '기간 칸 없음');
}
async function decade() {
  return until(async () => { const found = await matches(['button', 'link', 'gridcell'], /^[0-9]{4}년(?:$|,)/); return found.length === 10 && found; },
    '10년 범위 식별 실패');
}
// 지금 보기(거래/사진·기준)를 그대로 둔 채 년 → 그 해 → 그 달로 확대한다(navigate로 초기화하지 않는다).
async function zoomTo(year, month = null) {
  await unit('년');
  for (let attempt = 0; attempt < 1100; attempt++) {
    const nodes = await decade();
    const item = nodes.find((node) => yearPattern(year).test(name(node)));
    if (item) { await press(item); await settle(); break; }
    const years = nodes.map((n) => Number(name(n).match(/[0-9]{4}/)[0]));
    await press(await find(['button'], year < Math.min(...years) ? /^이전 10년$/ : /^다음 10년$/)); await settle();
  }
  if (month !== null) { await press(await period(year, month)); await settle(); }
}
async function openMonth(year, month) { await navigate(); await zoomTo(year, month); }
async function dayCell(date) {
  const [year, month, day] = date.split('-').map(Number);
  return until(() => find(['button', 'gridcell'], new RegExp(`^${year}년\\s*${month}월\\s*${day}일`), false), `날짜 칸 없음: ${date}`);
}
async function selectedDate(expected) {
  const [year, month, day] = expected.split('-').map(Number);
  const full = new RegExp(`^${year}년\\s*${month}월\\s*${day}일`);
  const count = async () => {
    let selected = 0;
    for (const node of await matches(['button', 'gridcell'], full)) {
      if (await isOn(node)) selected++;
    }
    return selected;
  };
  let last = 0;
  try { await until(async () => (last = await count()) === 1, 'wait'); } catch { /* 아래에서 판정 */ }
  assert.equal(last, 1, `선택 날짜 불일치: ${expected}`);
}
const GREEN = `function(){return [this,...this.querySelectorAll('*')].some(e=>{const c=getComputedStyle(e).backgroundColor.match(/[0-9.]+/g)?.map(Number);
  return c&&c[1]>c[0]+4&&c[1]>c[2]+4&&(c.length<4||c[3]>0);});}`;
async function green(node) { return cdp.call(node, GREEN); }
async function assertGreen(node, expected, label) {
  // 칸의 접근성 기록 표시와 초록 음영이 같이 맞아야 한다.
  assert.equal(await green(node), expected, `${label}: 초록 음영 불일치`);
}
async function monthGrid(year, greenMonths, label) {
  for (let month = 1; month <= 12; month++) {
    const node = await period(year, month);
    await until(async () => !/확인 중|불러오는 중/.test(name(await period(year, month))), '기록 조회 미종료');
    const expected = greenMonths.includes(month);
    assert.equal(/기록\s*있/.test(name(await period(year, month))), expected, `${label} ${month}월: 접근성 기록 표시 불일치`);
    await assertGreen(node, expected, `${label} ${month}월`);
  }
}
async function yearGrid(greenYears, label) {
  for (const node of await decade()) {
    const year = Number(name(node).match(/[0-9]{4}/)[0]);
    const expected = greenYears.includes(year);
    assert.equal(/기록\s*있/.test(name(node)), expected, `${label} ${year}년: 접근성 기록 표시 불일치`);
    await assertGreen(node, expected, `${label} ${year}년`);
  }
}
async function dayGreens(dates, expected, label) {
  for (const date of dates) await assertGreen(await dayCell(date), expected, `${label} ${date}`);
}
// 선택 기간 종합의 공개 글: 기록한 사진·업로드한 사진·거래·실현손익·매수 금액. "—"는 null.
async function summary(year, month = null) {
  const title = month === null ? `${year}년\\s*종합` : `${year}년\\s*${month}월\\s*종합`;
  const heading = await until(() => find(['heading'], new RegExp(`^${title}$`), false), `선택 기간 종합 제목 없음: ${title}`);
  const text = await cdp.call(heading, `function(){let e=this.parentElement;
    while(e&&e!==document.body){const t=e.innerText;if(/기록(?:한)?\\s*(?:사진|캡처)/.test(t)&&/업로드/.test(t))return t;e=e.parentElement;}return '';}`);
  assert(text, '선택 기간 요약의 공개 영역을 식별할 수 없습니다.');
  const value = (label) => {
    const match = text.match(new RegExp(`${label}\\s*[:：]?\\s*([+−–—\\-]?[\\d,]+|—)`));
    assert(match, `요약 값 식별 실패: ${label}`);
    return match[1] === '—' ? null : Number(match[1].replaceAll(',', '').replace('−', '-'));
  };
  return { record: value('기록(?:한)?\\s*(?:사진|캡처)'), upload: value('업로드(?:한)?\\s*(?:사진|캡처)'), trades: value('거래(?:\\s*수)?'),
    pnl: value('실현손익'), buy: value('매수\\s*금액') };
}
async function expectSummary(year, month, expected, label) {
  const actual = await until(async () => {
    const got = await summary(year, month);
    return Object.entries(expected).every(([key, value]) => got[key] === value) ? got : null;
  }, `${label}: 선택 기간 종합이 기대와 다름`).catch(async () => summary(year, month));
  for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value, `${label}: ${key}`);
}
// 명세의 기간 기대값(overview_fields 순서)에서 요약 비교값을 만든다.
function fromSpec(row) {
  const values = row || [0, 0, 0, null, null, null, 0, 0];
  return { record: values[0], upload: values[1], trades: values[2], buy: values[3], pnl: values[5] };
}
async function dialog(title) { return until(() => find(['dialog'], new RegExp(`^${title}$`), false), `대화 상자 없음: ${title}`); }
async function fill(label, text) {
  const node = await find(['textbox', 'combobox', 'spinbutton'], new RegExp(`^${escape(label)}$`), true, 'dialog');
  await cdp.call(node, 'function(){this.scrollIntoView({block:"center"});this.focus();this.select?.();}');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
  await cdp.send('Input.insertText', { text });
}
// 대화 상자의 날짜 입력(input type=date): 공개 DOM의 값을 바꾸고 input·change를 보낸다.
async function dialogDate(value = null) {
  const node = await dialog('거래 (?:입력|수정)');
  return cdp.call(node, `function(value){const input=this.querySelector('input[type=date]');if(!input)return null;
    if(value!==null){const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));}
    return input.value;}`, [value]);
}
async function withWrites(allowed, action) {
  writes = allowed;
  try { return await action(); } finally { writes = null; }
}
async function localStore() {
  return cdp.eval('(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);}return o;})()');
}

let baseline, created = null, fault = null;
const held = new Set();
const dialogs = [];
const seoul = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
async function freshStorage() {
  // 시나리오마다 새 프로필과 같은 출발점: 이 기기 저장소를 비우고 다시 읽는다(로그인 쿠키는 그대로).
  await cdp.eval('localStorage.clear();sessionStorage.clear();');
  await reload(); await navigate();
}
async function remembered(date) {
  const store = await localStore();
  return Object.values(store).some((value) => String(value).includes(date));
}
async function addTempTrade(date) {
  await press(await find(['button'], /^거래 입력$/)); await dialog('거래 입력');
  await dialogDate(date);
  await press(await find(['button'], /^매수$/, true, 'dialog'));
  await fill('종목', TEMP_TRADE.instrument); await fill('수량(주)', TEMP_TRADE.quantity);
  await fill('단가(원)', TEMP_TRADE.price); await fill('금액(원)', TEMP_TRADE.amount);
  await withWrites([{ method: 'POST', path: /^\/api\/trades$/ }], async () => {
    await press(await find(['button'], /^저장$/, true, 'dialog'));
    created = await until(async () => (await api('/api/trades?limit=500')).items.find((t) => !baseline.trades.items.some((b) => b.id === t.id)), '임시 기록이 저장되지 않음');
  });
  assert.equal(created.date, date, '임시 기록 날짜');
  await until(async () => !(await find(['dialog'], /^거래 입력$/, false)), '저장 뒤 대화 상자가 남음');
}
async function removeTempTrade() {
  if (!created) return;
  const id = created.id;
  await withWrites([{ method: 'DELETE', path: new RegExp(`^/api/trades/${id}$`) }], async () => {
    const code = await cdp.eval(`fetch('/api/trades/${id}',{method:'DELETE'}).then(r=>r.status)`);
    assert.equal(code, 200, '임시 기록 원복 삭제 실패');
  });
  created = null;
}

try {
  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let spawnError; edge.on('error', () => { spawnError = true; exited = true; }); edge.on('exit', () => { exited = true; });
  const port = await until(() => { assert(!spawnError, 'Edge 시작 실패'); const file = join(profile, 'DevToolsActivePort');
    return existsSync(file) && Number(readFileSync(file, 'utf8').split('\n')[0]); }, '자신의 Edge CDP 포트 조회 실패', 12000);
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((item) => item.type === 'page');
  assert(target, 'Edge 페이지 없음');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  cdp = new CDP(ws);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Accessibility.enable');
  await cdp.send('Network.enable'); await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: true });
  cdp.on('Page.javascriptDialogOpening', ({ type }) => { dialogs.push(type); return cdp.send('Page.handleJavaScriptDialog', { accept: acceptDialog }); });
  cdp.on('Runtime.exceptionThrown', () => { report.exceptions++; });
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== BASE) { report.errors.push('시험 출처 외 요청 차단'); await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return; }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const ok = writes?.some((w) => w.method === request.method && w.path.test(url.pathname));
      (ok ? report.allowed_writes : report.blocked_writes).push({ method: request.method, path: url.pathname.replace(/[0-9a-f-]{36}/i, '{id}') });
      if (!ok) { await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return; }
    }
    if (fault && request.method === 'GET' && /^\/api\/(calendar(?:\/|$)|trades$)/.test(url.pathname)) {
      fault.hits++;
      if (fault.mode === 'hold') { held.add(requestId); return; }
      await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 500, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify({ detail: 'F12 합성 조회 오류입니다. 다시 시도해 주세요.' })).toString('base64') }); return;
    }
    await cdp.send('Fetch.continueRequest', { requestId });
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval('document.readyState==="complete"'), '로그인 페이지 준비 실패');
  const status = await withWrites([{ method: 'POST', path: /^\/api\/auth\/login$/ }], () =>
    cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(manifest.account)})}).then(r=>r.status)`));
  assert.equal(status, 200, '새 합성 시험 계정 로그인 실패');
  await reload(); await navigate();
  baseline = await readState();
  assert.equal(baseline.photos.total, spec.assets.length, '준비 부족: 사진 수');
  assert.equal(baseline.trades.total, spec.trades.length, '준비 부족: 거래 수');
  const latestMay = spec.latest['2026-05'].record;            // 명세: 5월 최근 기록일 2026-05-29
  const latestJune = spec.latest['2026-06'].record;           // 2026-06-15

  await check('① 자동 최근일 29를 본 뒤 6월로 가서 5월 31 기록을 더해도 5월 재진입은 29', async () => {
    await freshStorage();
    await openMonth(2026, 5); await selectedDate(latestMay);
    assert(await remembered(latestMay), '자동으로 정한 최근 기록일을 마지막으로 보던 날짜로 기억하지 않음');
    // 달 진입·재진입은 월 격자로 한다(일 보기의 이전/다음 달은 표시 범위만 옮기고 선택을 바꾸지 않는다, 계약 F12).
    await unit('월'); await press(await period(2026, 6)); await settle(); await selectedDate(latestJune);
    await addTempTrade('2026-05-31');
    await unit('월'); await press(await period(2026, 5)); await settle();
    await until(async () => green(await dayCell('2026-05-31')), '시험 전제: 새 5월 31 기록이 화면에 보여야 함');
    await selectedDate(latestMay);
  });
  await removeTempTrade().catch((error) => report.errors.push(`원복 삭제: ${error.message}`));

  await check('② 명시적 링크로 5/18을 본 뒤 다른 달을 거쳐 5월로 오면 18', async () => {
    await freshStorage();
    await navigate('/#/calendar?date=2026-05-18'); await reload(); await navigate('/#/calendar?date=2026-05-18');
    await selectedDate('2026-05-18');
    await unit('월'); await press(await period(2026, 6)); await settle(); await selectedDate(latestJune);
    await unit('월'); await press(await period(2026, 5)); await settle(); await selectedDate('2026-05-18');
  });

  await check('③ 이번 달 기억이 있으면 날짜 없는 첫 진입의 오늘이 그 기억을 덮지 않고, 월 재진입은 기억', async () => {
    await freshStorage();
    const today = seoul();
    const [y, m, d] = today.split('-').map(Number);
    const keep = `${y}-${String(m).padStart(2, '0')}-${d === 10 ? '11' : '10'}`;
    await selectedDate(today);                                   // 첫 진입 기본은 오늘
    await press(await dayCell(keep)); await selectedDate(keep);
    assert(await remembered(keep), '이번 달에 고른 날을 기억하지 않음');
    await navigate('/#/calendar'); await reload(); await navigate('/#/calendar');
    await selectedDate(today);
    assert(await remembered(keep), '날짜 없는 첫 진입의 오늘이 이번 달 기억을 덮음');
    const other = m === 1 ? 2 : m - 1;   // 다른 달에 들어갔다가 이번 달로 다시 들어온다(월 격자)
    await unit('월'); await press(await period(y, other)); await settle();
    await unit('월'); await press(await period(y, m)); await settle(); await selectedDate(keep);
  });

  await check('조회 중·실패 동안의 날짜는 기억하지 않고, 확정된 대체일은 기억', async () => {
    await freshStorage();
    await openMonth(2026, 5); await unit('월');
    fault = { mode: 'hold', hits: 0 };
    try {
      await press(await period(2026, 10)); await settle();
      await until(() => fault.hits > 0, '준비 부족: 조회 지연 주입 경로 미도달');
      await pause(500);
      assert(!(await remembered('2026-10-')), '조회 중인 10월의 날짜를 기억함');
      fault.mode = 'fail';
      for (const requestId of held) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
      held.clear();
      await until(async () => (await matches(['button'], /다시 시도|재시도/)).length > 0, '오류 후 재시도 없음');
      assert(!(await remembered('2026-10-')), '조회 실패한 10월의 날짜를 기억함');
    } finally { fault = null; }
    for (let attempt = 0; attempt < 5; attempt++) {
      const retries = await matches(['button'], /다시 시도|재시도/);
      if (!retries.length) break;
      await press(retries[0]); await settle();
    }
    await selectedDate('2026-10-01');
    await until(() => remembered('2026-10-01'), '확정된 빈 달 대체일(10월 1일)을 기억하지 않음');
  });

  await check('명시적 로그아웃: 대화 상자·남은 모달·쓰기 차단 구분, 이력 정리', async () => {
    await openMonth(2026, 5); await press(await dayCell('2026-05-20')); await selectedDate('2026-05-20');
    const before = await localStore();
    const historyKeys = Object.keys(before).filter((key) => /\d{4}-\d{2}-\d{2}/.test(String(before[key])));
    assert(historyKeys.length, '로그아웃 전에 선택일 이력이 없음');
    await cdp.send('Page.navigate', { url: `${BASE}/#/settings` });
    await until(() => find(['button'], /^로그아웃$/, false), '로그아웃 단추 없음'); await settle(); await pause(300);
    const modals = (await matches(['dialog', 'alertdialog'], /.*/)).length;
    const dialogsBefore = dialogs.length, writesBefore = report.allowed_writes.length, blockedBefore = report.blocked_writes.length;
    await withWrites([{ method: 'POST', path: /^\/api\/auth\/logout$/ }], async () => {
      acceptDialog = true;
      try {
        await press(await find(['button'], /^로그아웃$/));
        await until(async () => !(await cdp.eval("fetch('/api/auth/status').then(r=>r.json()).then(j=>j.authenticated)")), '로그아웃되지 않음');
      } finally { acceptDialog = false; }
    });
    report.notes.push(`로그아웃: 열린 모달 ${modals}개, 브라우저 대화 상자 ${dialogs.length - dialogsBefore}개, ` +
      `보낸 쓰기 ${report.allowed_writes.slice(writesBefore).map((w) => `${w.method} ${w.path}`).join(', ') || '없음'}, 차단 ${report.blocked_writes.length - blockedBefore}개`);
    assert(report.allowed_writes.slice(writesBefore).some((w) => w.method === 'POST' && w.path === '/api/auth/logout'), '로그아웃 요청을 보내지 않음');
    const after = await localStore();
    for (const key of historyKeys) assert(!(key in after), '로그아웃 뒤 선택일 이력이 남음');
  });

  await check('서비스 워커 캐시 이름 moa-shell-v21', async () => {
    const text = await cdp.eval("fetch('/sw.js',{cache:'no-store'}).then(r=>r.text())");
    assert(text.includes('moa-shell-v21'), '서비스 워커 캐시 이름이 v21이 아님');
  });

  await check('원본 사진 6·거래 4 그대로, 임시 기록 없음', async () => {
    const status = await withWrites([{ method: 'POST', path: /^\/api\/auth\/login$/ }], () =>
      cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(manifest.account)})}).then(r=>r.status)`));
    assert.equal(status, 200, '확인용 다시 로그인 실패');
    assert.deepEqual(await readState(), baseline, '원본 자료가 바뀌었거나 임시 기록이 남음');
    assert.deepEqual(report.blocked_writes, [], '열지 않은 쓰기 요청');
  });
  const failed = report.checks.filter((c) => c.result !== '통과');
  report.status = failed.length ? `실패 ${failed.length}개` : '날짜 기억 회귀·로그아웃 확인 통과';
  if (report.exceptions) report.notes.push(`앱 JavaScript 예외 ${report.exceptions}회(본문 미기록)`);
} catch (error) { report.status = '중단'; report.errors.push(error.message); process.exitCode = 1; }
finally {
  if (cdp) {
    for (const requestId of held) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
    if (created) {
      writes = [{ method: 'DELETE', path: new RegExp(`^/api/trades/${created.id}$`) }];
      await cdp.eval(`fetch('/api/trades/${created.id}',{method:'DELETE'}).then(r=>r.status)`).then((code) => report.notes.push(`정리: 남은 임시 기록 삭제 ${code}`)).catch(() => report.errors.push('임시 기록 정리 실패'));
      writes = null;
    }
    await cdp.send('Browser.close').catch(() => {}); cdp.ws.close();
  }
  if (edge && !exited) { for (let i = 0; i < 20 && !exited; i++) await pause(100); if (!exited) edge.kill(); for (let i = 0; i < 20 && !exited; i++) await pause(100); }
  const within = relative(resolve(tmpdir()), resolve(work));
  assert(!isAbsolute(within) && !within.startsWith('..') && within.startsWith('moa-f12-edge-'), '임시 프로필 정리 범위 불일치');
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.errors.push('Edge 임시 프로필 정리 필요'); }
  if (report.checks.some((c) => c.result !== '통과') || report.errors.length) process.exitCode = 1;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, output, checks: report.checks, errors: report.errors, notes: report.notes,
    allowed_writes: report.allowed_writes, blocked_writes: report.blocked_writes }, null, 2));
}
