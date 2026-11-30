// F12 남은 필수 확인(Claude 검증): 하나로 합친 달력(F19, 예전 '사진 보기 기준의 상위 유지'를 대신), 임시 거래 추가·날짜 수정·삭제 뒤 갱신, 1900/9999 경계,
// 날짜 기억(날짜만·손상·거절)과 로그아웃, 중단·중복 모션. 계약 F12(9082614)와 합성 명세(tests/f12_calendar_fixture.json)로만
// 기대값을 정한다. 앱 구현·전용 CSS·내부 상태는 보지 않고 공개 DOM·접근성 이름·네트워크만 쓴다.
// 실행 슬롯에서만: node tests/check_f12_extra.mjs <Git 밖 manifest.json> --run
// 쓰기는 합성 로그인 1회, 이 실행이 만든 임시 거래 1건의 추가·수정·삭제, 마지막 로그아웃만 연다. 원본 사진 6·거래 4는 끝에서 그대로인지 본다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const spec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'f12_calendar_fixture.json'), 'utf8'));
assert(process.argv.length === 4 && process.argv[3] === '--run', '실행 슬롯 필요: node tests/check_f12_extra.mjs <합성 manifest.json> --run');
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
const output = mkdtempSync(join(tmpdir(), 'moa-f12-extra-results-'));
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
// 지금 화면을 그대로 둔 채 년 → 그 해 → 그 달로 확대한다(navigate로 초기화하지 않는다). F19 뒤로는 거래/사진·기준 전환이 없다.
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
  // 영역은 '기록한 사진'과 '거래'를 함께 품은 가장 가까운 조상으로 찾는다. 업로드한 사진 줄이 없어도 영역은 찾고(0.13.0에서 빠짐),
  // 그 값은 undefined로 돌려 expectSummary가 따로 판정한다(계약 618행은 아직 업로드한 사진 수를 요구한다 — 기대값은 바꾸지 않음).
  const text = await cdp.call(heading, `function(){let e=this.parentElement;
    while(e&&e!==document.body){const t=e.innerText;if(/기록(?:한)?\\s*(?:사진|캡처)/.test(t)&&/거래/.test(t))return t;e=e.parentElement;}return '';}`);
  assert(text, '선택 기간 요약의 공개 영역을 식별할 수 없습니다.');
  const value = (label, optional = false) => {
    const match = text.match(new RegExp(`${label}\\s*[:：]?\\s*([+−–—\\-]?[\\d,]+|—)`));
    if (!match && optional) return undefined;
    assert(match, `요약 값 식별 실패: ${label}`);
    return match[1] === '—' ? null : Number(match[1].replaceAll(',', '').replace('−', '-'));
  };
  return { record: value('기록(?:한)?\\s*(?:사진|캡처)'), upload: value('업로드(?:한)?\\s*(?:사진|캡처)', true), trades: value('거래(?:\\s*수)?'),
    pnl: value('실현손익'), buy: value('매수\\s*금액') };
}
// 업로드한 사진 수는 마지막에 따로 본다: 다른 값(기록한 사진·거래·실현손익·매수 금액)의 갱신 판정이 그 줄의 유무에 가려지지 않게.
async function expectSummary(year, month, expected, label) {
  const keys = Object.keys(expected).filter((k) => k !== 'upload');
  const actual = await until(async () => {
    const got = await summary(year, month);
    return keys.every((key) => got[key] === expected[key]) ? got : null;
  }, `${label}: 선택 기간 종합이 기대와 다름`).catch(async () => summary(year, month));
  for (const key of keys) assert.equal(actual[key], expected[key], `${label}: ${key}`);
  if ('upload' in expected) {
    // 진단 전용(MOA_F12_UPLOAD_NOTE=1): 업로드한 사진 줄이 없으면 실패 대신 기록만 하고 이어 간다. 판정 실행은 이 값 없이 한다.
    if (actual.upload === undefined && process.env.MOA_F12_UPLOAD_NOTE === '1') { report.notes.push(`진단: ${label} 종합에 업로드한 사진 수 없음`); return; }
    assert.notEqual(actual.upload, undefined, `${label}: 선택 기간 종합에 '업로드한 사진' 수가 없음(계약 618행 "기록한 사진 수·업로드한 사진 수·거래 수·실현손익") — 나머지 값은 맞음`);
    assert.equal(actual.upload, expected.upload, `${label}: upload`);
  }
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

let baseline, created = null, historyKeys = [];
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
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  cdp.on('Page.javascriptDialogOpening', ({ type }) => { report.notes.push(`브라우저 대화 상자(${type}) ${acceptDialog ? '수락' : '거절'}`); return cdp.send('Page.handleJavaScriptDialog', { accept: acceptDialog }); });
  cdp.on('Runtime.exceptionThrown', () => { report.exceptions++; });
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== BASE) { report.errors.push('시험 출처 외 요청 차단'); await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return; }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const ok = writes?.some((w) => w.method === request.method && w.path.test(url.pathname));
      (ok ? report.allowed_writes : report.blocked_writes).push({ method: request.method, path: url.pathname.replace(/[0-9a-f-]{36}/i, '{id}') });
      if (!ok) { await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return; }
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
  const startStore = await localStore();

  // ---------------------------------------------------------------- 사진 보기 기준의 상위 유지
  const recordMonths = spec.months_2026.record.map((m) => Number(m.month.slice(5)));
  const yearsBy = (index) => Object.entries(spec.years.items).filter(([, row]) => row[index] > 0 || row[2] > 0).map(([y]) => Number(y));
  const dayDates = (basis) => {
    const photos = spec.assets.flatMap((a) => (basis === 'record' ? a.dates : [a.upload_date]));
    return [...new Set([...photos, ...spec.trades.map((t) => t.date)])].filter((d) => d.startsWith('2026-05'));
  };
  // F19(main d659626): 거래/사진·기록일/업로드일 전환을 없애고 달력의 사진은 기록일 기준만 쓴다. 초록은 거래 또는 사진(기록일)이 있는 기간이다.
  //   예전 주소의 view=photos·basis=upload는 무시하고 같은 날짜로 연다. (예전 세 점검 '사진 보기 기록일/업로드일 기준이 이어짐'·'거래 보기의
  //   사진 기준은 기록일'을 대신한다. 기대값은 그대로 합성 명세에서: 기록일 기준 = yearsBy(0)·recordMonths·dayDates('record').)
  const uploadOnlyDays = dayDates('upload').filter((d) => !dayDates('record').includes(d));      // 업로드일에만 있는 날(5월 7일)
  const uploadOnlyYears = yearsBy(1).filter((y) => !yearsBy(0).includes(y));                     // 업로드일에만 있는 해(2027·2031)
  const TOGGLES = ['거래', '사진', '기록일', '업로드일'];
  const toggleNames = async () => (await matches(controlRoles, new RegExp(`^(?:${TOGGLES.join('|')})$`))).map(name);
  await check('F19 하나로 합친 달력: 전환 없음, 일·월·년 초록은 거래 또는 사진(기록일), 업로드일에만 있는 날·해는 초록 아님', async () => {
    await navigate();
    assert.deepEqual(await toggleNames(), [], '거래/사진·기록일/업로드일 전환이 남아 있음');
    assert(uploadOnlyDays.length && uploadOnlyYears.length, '판정 전제: 업로드일에만 있는 날·해가 명세에 있음');
    await unit('년'); assert.deepEqual(await toggleNames(), [], '년 보기에 전환이 남아 있음');
    await yearGrid(yearsBy(0), '년(기록일·거래)');
    await zoomTo(2026); assert.deepEqual(await toggleNames(), [], '월 보기에 전환이 남아 있음');
    await monthGrid(2026, recordMonths, '월(기록일·거래)');
    await press(await period(2026, 5)); await settle();
    await dayGreens(dayDates('record'), true, '일(기록일·거래)'); await dayGreens([...uploadOnlyDays, '2026-05-30'], false, '일(업로드일에만 있는 날·빈 날)');
  });
  await check('F19 예전 주소 view=photos&basis=upload는 무시: 같은 날짜로 열리고 일·월·년 초록은 기록일 기준', async () => {
    await navigate('/#/calendar?date=2026-05-20&view=photos&basis=upload');
    await selectedDate('2026-05-20');
    assert.deepEqual(await toggleNames(), [], '예전 주소로 열었더니 전환이 보임');
    await dayGreens(dayDates('record'), true, '예전 주소 일'); await dayGreens(uploadOnlyDays, false, '예전 주소 일(업로드일에만 있는 날)');
    await unit('월'); await monthGrid(2026, recordMonths, '예전 주소 월');
    await unit('년'); await yearGrid(yearsBy(0), '예전 주소 년');
  });

  // ---------------------------------------------------------------- 임시 거래 추가·날짜 수정·삭제 뒤 갱신(다시 읽기 없음)
  const year2026 = fromSpec(spec.years.items['2026']);
  await check('임시 거래 추가 뒤 일·월·년 초록과 요약 갱신', async () => {
    await openMonth(2026, 8);
    await press(await dayCell(TEMP_TRADE.date)); await selectedDate(TEMP_TRADE.date);
    await dayGreens([TEMP_TRADE.date], false, '추가 전');
    await press(await find(['button'], /^거래 입력$/)); await dialog('거래 입력');
    const prefilled = await dialogDate();
    if (prefilled !== TEMP_TRADE.date) { report.notes.push(`거래 입력의 날짜가 선택일로 채워지지 않음(${prefilled || '빈 값'}): 시험이 선택일로 넣음`); await dialogDate(TEMP_TRADE.date); }
    await press(await find(['button'], /^매수$/, true, 'dialog'));
    await fill('종목', TEMP_TRADE.instrument); await fill('수량(주)', TEMP_TRADE.quantity);
    await fill('단가(원)', TEMP_TRADE.price); await fill('금액(원)', TEMP_TRADE.amount);
    await withWrites([{ method: 'POST', path: /^\/api\/trades$/ }], async () => {
      await press(await find(['button'], /^저장$/, true, 'dialog'));
      created = await until(async () => (await api('/api/trades?limit=500')).items.find((t) => !baseline.trades.items.some((b) => b.id === t.id)), '임시 거래가 저장되지 않음');
    });
    assert.deepEqual([created.date, created.side, created.instrument, created.quantity, created.price, created.amount],
      [TEMP_TRADE.date, 'buy', TEMP_TRADE.instrument, 1, 10, 10], '저장된 임시 거래 값');
    await until(async () => !(await find(['dialog'], /^거래 입력$/, false)), '저장 뒤 대화 상자가 남음');
    await until(async () => green(await dayCell(TEMP_TRADE.date)), '추가 뒤 일 보기 초록 미갱신');
    await unit('월'); await monthGrid(2026, [...recordMonths, 8], '추가 뒤 월');
    await expectSummary(2026, 8, { record: 0, upload: 0, trades: 1, buy: 10, pnl: null }, '추가 뒤 8월 종합');
    await unit('년'); await expectSummary(2026, null, { ...year2026, trades: year2026.trades + 1, buy: year2026.buy + 10 }, '추가 뒤 2026년 종합');
    await screenshot('trade-added-year');
  });
  await check('임시 거래 날짜 수정 뒤 갱신', async () => {
    assert(created, '앞 단계에서 임시 거래를 만들지 못함');
    await openMonth(2026, 8); await press(await dayCell(TEMP_TRADE.date)); await settle();
    await press(await find(['button'], new RegExp(`^${escape(TEMP_TRADE.instrument)} 매수 1주`))); await dialog('거래 수정');
    await dialogDate(TEMP_TRADE.moved);
    await withWrites([{ method: 'PATCH', path: new RegExp(`^/api/trades/${created.id}$`) }], async () => {
      await press(await find(['button'], /^저장$/, true, 'dialog'));
      await until(async () => (await api('/api/trades?limit=500')).items.find((t) => t.id === created.id)?.date === TEMP_TRADE.moved, '날짜 수정이 저장되지 않음');
    });
    await until(async () => !(await find(['dialog'], /^거래 수정$/, false)), '저장 뒤 대화 상자가 남음');
    await unit('월'); await monthGrid(2026, [...recordMonths, 9], '수정 뒤 월');
    await press(await period(2026, 9)); await settle(); await dayGreens([TEMP_TRADE.moved], true, '수정 뒤 9월 일');
    await unit('월'); await expectSummary(2026, 9, { record: 0, upload: 0, trades: 1, buy: 10, pnl: null }, '수정 뒤 9월 종합');
    await press(await period(2026, 8)); await settle(); await dayGreens([TEMP_TRADE.date], false, '수정 뒤 8월 일');
    await unit('월'); await expectSummary(2026, 8, { record: 0, upload: 0, trades: 0, buy: null, pnl: null }, '수정 뒤 8월 종합');
    await unit('년'); await expectSummary(2026, null, { ...year2026, trades: year2026.trades + 1, buy: year2026.buy + 10 }, '수정 뒤 2026년 종합');
  });
  await check('임시 거래 삭제 뒤 갱신', async () => {
    assert(created, '앞 단계에서 임시 거래를 만들지 못함');
    await openMonth(2026, 9); await press(await dayCell(TEMP_TRADE.moved)); await settle();
    await press(await find(['button'], new RegExp(`^${escape(TEMP_TRADE.instrument)} 매수 1주`))); await dialog('거래 수정');
    await withWrites([{ method: 'DELETE', path: new RegExp(`^/api/trades/${created.id}$`) }], async () => {
      acceptDialog = true;
      try {
        await press(await find(['button'], /^이 거래 삭제$/, true, 'dialog')); await pause(300);
        // 앱 안의 확인 단계가 있으면 그 버튼을 누른다(이름은 공개 화면에서 찾는다).
        const confirm = await find(['button'], /^(삭제|삭제하기|지우기|예, 삭제)$/, false);
        if (confirm) await press(confirm);
        await until(async () => !(await api('/api/trades?limit=500')).items.some((t) => t.id === created.id), '삭제가 저장되지 않음');
      } finally { acceptDialog = false; }
    });
    created = null;
    await settle();
    await dayGreens([TEMP_TRADE.moved], false, '삭제 뒤 9월 일');
    await unit('월'); await monthGrid(2026, recordMonths, '삭제 뒤 월');
    await expectSummary(2026, 9, { record: 0, upload: 0, trades: 0, buy: null, pnl: null }, '삭제 뒤 9월 종합');
    await unit('년'); await expectSummary(2026, null, year2026, '삭제 뒤 2026년 종합');
  });

  // ---------------------------------------------------------------- 1900/9999 경계
  const stuck = async (button, heading) => {
    // 그 방향 단추가 없거나 꺼져 있거나, 눌러도 표시 범위가 바뀌지 않아야 한다.
    const node = await find(['button'], new RegExp(`^${button}$`), false);
    if (!node) return;
    const disabled = node.properties?.some((p) => p.name === 'disabled' && (p.value?.value === true || p.value?.value === 'true')) ||
      await cdp.call(node, 'function(){return this.disabled||this.getAttribute("aria-disabled")==="true";}');
    if (disabled) return;
    await press(node); await settle();
    assert(await find(['heading'], heading, false), `${button}: 유효 범위 밖으로 이동`);
  };
  await check('1900년 하한: 년·월·일 이동 막힘', async () => {
    await navigate(); await zoomTo(1900); await unit('년');
    assert(await find(['heading'], /^1900~1909년$/, false), '1900년대 표시 제목');
    const years = (await decade()).map((n) => Number(name(n).match(/[0-9]{4}/)[0]));
    assert.deepEqual(years, [1900, 1901, 1902, 1903, 1904, 1905, 1906, 1907, 1908, 1909]);
    await stuck('이전 10년', /^1900~1909년$/);
    await press(await period(1900)); await settle(); await stuck('이전 해', /^1900년$/);
    await press(await period(1900, 1)); await settle(); await selectedDate('1900-01-01');
    await stuck('이전 달', /^1900년 1월/); await stuck('이전 날', /^1900년 1월 1일/);
  });
  await check('9999년 상한: 명시적 날짜 링크와 년·월·일 이동 막힘', async () => {
    await navigate('/#/calendar?date=9999-12-31'); await selectedDate('9999-12-31');
    await stuck('다음 날', /^9999년 12월 31일/); await stuck('다음 달', /^9999년 12월/);
    await unit('월'); await stuck('다음 해', /^9999년$/);
    await unit('년'); assert(await find(['heading'], /^9990~9999년$/, false), '9990년대 표시 제목');
    const nodes = await decade();
    assert.deepEqual(nodes.map((n) => Number(name(n).match(/[0-9]{4}/)[0])), Array.from({ length: 10 }, (_, i) => 9990 + i));
    await yearGrid(yearsBy(0), '9990년대');
    await stuck('다음 10년', /^9990~9999년$/);
    await screenshot('upper-bound-year');
  });

  // ---------------------------------------------------------------- 중단·중복 모션
  const consistent = async (label) => {
    await settle();
    assert(await cdp.eval('document.getAnimations().every(a=>a.playState!=="running")'), `${label}: 애니메이션이 남음`);
    const units = [];
    for (const value of ['일', '월', '년']) if (await pressed(value)) units.push(value);
    assert.equal(units.length, 1, `${label}: 일·월·년 선택이 하나가 아님`);
    const counts = { 일: await matches(['button', 'gridcell'], /^\d{4}년 \d+월 \d+일/), 월: await matches(['button', 'gridcell'], /^\d{4}년 \d+월,/),
      년: await matches(['button', 'gridcell'], /^\d{4}년,/) };
    for (const [value, nodes] of Object.entries(counts)) {
      if (value === units[0]) assert(nodes.length >= (value === '년' ? 10 : value === '월' ? 12 : 28), `${label}: ${value} 격자가 덜 그려짐`);
      else assert.equal(nodes.length, 0, `${label}: 다른 보기(${value})의 칸이 남음`);
    }
    const width = await cdp.eval('({w:innerWidth,s:document.documentElement.scrollWidth})');
    assert(width.s <= width.w + 1, `${label}: 가로 넘침`);
    return units[0];
  };
  await check('전환 중 화면 이탈·크기 변경·중복 조작 뒤 잔상 없음', async () => {
    await openMonth(2026, 5);
    await press(await find(controlRoles, /^월$/)); await cdp.send('Page.navigate', { url: `${BASE}/#/` });
    await pause(600); await navigate(); await consistent('화면 이탈 뒤');
    await openMonth(2026, 5);
    await press(await find(controlRoles, /^년$/));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: true });
    assert.equal(await consistent('전환 중 크기 변경 뒤'), '년', '크기 변경 뒤 마지막 선택(년)이 아님');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: true });
    const month = await find(controlRoles, /^월$/);
    await press(month); await press(month); await press(month);
    assert.equal(await consistent('같은 단추 연속 누름 뒤'), '월', '중복 조작 뒤 마지막 선택(월)이 아님');
    await screenshot('after-interrupts');
  });

  // ---------------------------------------------------------------- 날짜 기억: 날짜만·손상·거절, 로그아웃
  await check('선택일 기억은 날짜만 저장', async () => {
    await openMonth(2026, 5); await press(await dayCell('2026-05-04')); await selectedDate('2026-05-04');
    await openMonth(2026, 6); await press(await dayCell('2026-06-20')); await selectedDate('2026-06-20');
    const now = await localStore();
    historyKeys = Object.keys(now).filter((key) => now[key] !== startStore[key]);
    assert(historyKeys.length >= 1, '선택일 이력이 이 기기 저장소에 생기지 않음');
    const secrets = [manifest.account.username, manifest.account.password, 'F12 합성', '원', ...baseline.photos.items.map((p) => p.id), ...baseline.trades.items.map((t) => t.id)];
    for (const key of historyKeys) {
      for (const secret of secrets) assert(!now[key].includes(secret), '선택일 이력에 날짜 밖의 정보가 들어감');
      assert(/\d{4}-\d{2}-\d{2}/.test(now[key]), '선택일 이력에 날짜가 없음');
    }
    report.notes.push(`선택일 이력 키 ${historyKeys.length}개(이름은 공개 동작 전후 차이로 찾음)`);
  });
  await check('손상·다른 달·없는 날짜 이력과 저장 거절이 화면을 막지 않음', async () => {
    assert(historyKeys.length, '앞 단계에서 이력 키를 찾지 못함');
    const latestMay = spec.latest['2026-05'].record;
    for (const [label, change] of [
      ['깨진 값', () => '{깨짐'],
      ['다른 달 날짜', (v) => v.replace(/2026-05-\d{2}/g, '2026-06-20')],
      ['없는 날짜', (v) => v.replace(/2026-05-\d{2}/g, '2026-05-32')],
    ]) {
      const saved = await localStore();
      for (const key of historyKeys) await cdp.eval(`localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(change(saved[key] || ''))})`);
      await reload(); await openMonth(2026, 5);
      await selectedDate(latestMay).catch(() => { throw new Error(`${label}: 5월이 최근 기록일(${latestMay})로 열리지 않음`); });
    }
    // 저장 거절: 계약은 "화면 사용을 막지 않는다"까지다(기억까지 요구하지 않는다). 고르기·보기 전환이 되는지만 본다.
    const before = report.exceptions;
    await cdp.eval('Storage.prototype.setItem=function(){throw new DOMException("거절","QuotaExceededError");}');
    await press(await dayCell('2026-05-02')); await selectedDate('2026-05-02');
    await unit('월'); await unit('일');
    const chosen = await until(async () => {
      const nodes = await matches(['button', 'gridcell'], /^2026년 5월 \d+일/);
      let on = 0; for (const n of nodes) if (await isOn(n)) on++; return on === 1;
    }, '저장 거절 뒤 일 보기에서 선택일이 하나가 아님');
    assert(chosen);
    assert.equal(report.exceptions, before, '저장 거절 때 앱 예외');
    await reload();
  });
  await check('명시적 로그아웃 때 선택일 이력만 지움', async () => {
    await navigate(); await openMonth(2026, 5); await press(await dayCell('2026-05-20')); await selectedDate('2026-05-20');
    const before = await localStore();
    assert(historyKeys.some((key) => key in before), '로그아웃 전에 이력이 없음');
    await cdp.send('Page.navigate', { url: `${BASE}/#/settings` });
    // 설정 화면은 밀려 들어오는 전환이 있다. 전환 중에 누르면 마우스가 단추에 닿지 않아(요청 0) 끝난 뒤 누른다.
    await until(() => find(['button'], /^로그아웃$/, false), '로그아웃 단추 없음'); await settle(); await pause(300);
    await withWrites([{ method: 'POST', path: /^\/api\/auth\/logout$/ }], async () => {
      acceptDialog = true;   // 로그아웃 확인 창이 있으면 수락한다(이 실행이 띄운 headless Edge 안)
      try {
        await press(await until(() => find(['button'], /^로그아웃$/, false), '로그아웃 단추 없음'));
        await until(async () => !(await cdp.eval("fetch('/api/auth/status').then(r=>r.json()).then(j=>j.authenticated)")), '로그아웃되지 않음');
      } finally { acceptDialog = false; }
    });
    const after = await localStore();
    for (const key of historyKeys) assert(!(key in after), '로그아웃 뒤 선택일 이력이 남음');
    // 이력 밖의 항목(최근 검색어 등)은 계약상 함께 지워질 수 있어 판정하지 않고 수만 남긴다.
    report.notes.push(`로그아웃 뒤 이 기기 저장소 키 ${Object.keys(before).length}개 → ${Object.keys(after).length}개`);
  });

  // ---------------------------------------------------------------- 원본 보존
  await check('원본 사진 6·거래 4 그대로, 임시 거래 없음', async () => {
    const status = await withWrites([{ method: 'POST', path: /^\/api\/auth\/login$/ }], () =>
      cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(manifest.account)})}).then(r=>r.status)`));
    assert.equal(status, 200, '확인용 다시 로그인 실패');
    assert.deepEqual(await readState(), baseline, '원본 자료가 바뀌었거나 임시 거래가 남음');
    assert.deepEqual(report.blocked_writes, [], '열지 않은 쓰기 요청');
  });
  const failed = report.checks.filter((c) => c.result !== '통과');
  report.status = failed.length ? `실패 ${failed.length}개` : '이 스크립트의 자동 확인 통과';
  if (report.exceptions) report.notes.push(`앱 JavaScript 예외 ${report.exceptions}회(본문 미기록)`);
} catch (error) { report.status = '중단'; report.errors.push(error.message); process.exitCode = 1; }
finally {
  if (cdp && created) {
    // 실패로 임시 거래가 남았으면 이 실행이 만든 그 한 건만 지운다.
    writes = [{ method: 'DELETE', path: new RegExp(`^/api/trades/${created.id}$`) }];
    await cdp.eval(`fetch('/api/trades/${created.id}',{method:'DELETE'}).then(r=>r.status)`).then((code) => report.notes.push(`정리: 남은 임시 거래 삭제 ${code}`)).catch(() => report.errors.push('임시 거래 정리 실패'));
    writes = null;
  }
  if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.ws.close(); }
  if (edge && !exited) { for (let i = 0; i < 20 && !exited; i++) await pause(100); if (!exited) edge.kill(); for (let i = 0; i < 20 && !exited; i++) await pause(100); }
  const within = relative(resolve(tmpdir()), resolve(work));
  assert(!isAbsolute(within) && !within.startsWith('..') && within.startsWith('moa-f12-edge-'), '임시 프로필 정리 범위 불일치');
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.errors.push('Edge 임시 프로필 정리 필요'); }
  if (report.checks.some((c) => c.result !== '통과') || report.errors.length) process.exitCode = 1;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, output, checks: report.checks, errors: report.errors, notes: report.notes,
    allowed_writes: report.allowed_writes, blocked_writes: report.blocked_writes }, null, 2));
}
