// ※ 0.24.1(앱 제보 60)부터 판 가로 밀기는 단계(일→월→년)가 아니라 이전·다음 기간(달·해·10년)으로 바뀌었다.
//   아래 단계 밀기 점검은 예전 F15 동작 기록으로 남기며 지금 main에서는 맞지 않는다(새 동작은 docs/api-contract.md 0.24.1 절).
// F15 독립 UI 점검: 지시서 docs/tasks/F15-calendar-swipe.md의 사양 1~7과 계약 F12의 공개 이름만 기준으로 한다.
// 구현 내부(클래스·변수·전용 CSS)를 참조하지 않는다. 터치 포인터(pointerType touch)는 CDP 터치 입력으로 흉내 낸다.
// 실행(헤드리스 슬롯 배정 후에만): node tests/check_calendar_swipe.mjs   (MOA_TEST_ROOT=후보 트리, MOA_TEST_PYTHON=python)
// 이 스크립트가 임시 MOA_DATA_DIR로 127.0.0.1:8772 시험 서버를 직접 띄우고, 끝나면 서버·Edge·임시 폴더를 모두 정리한다.
// 방향은 사용자 피드백으로 반전된 main 동작(c6e84a6, 병합 9a79542)을 따른다(이 판은 469dcc8의 반전 점검을 그대로 가져왔다).
//   지시서 docs/tasks/F15-calendar-swipe.md 3·18행과 docs/verification.md 185행은 아직 예전 방향으로 적혀 있다(총괄에 알림).
// F19(0.13.0)로 거래/사진·기록일/업로드일 전환이 없어져 그 전환을 쓰던 점검 하나를 F19 계약대로 바꿨다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 앱 트리: 기본은 이 저장소. MOA_TEST_ROOT로 통합 후보를 띄운다(읽기만). 서버는 tests/trade_side_server.py(후보 트리에 바이트코드 안 남김).
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(HERE, '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const LAUNCHER = join(HERE, 'trade_side_server.py');
const PORT = Number(process.env.MOA_F15_PORT || 8772);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const WIDTH = 390, HEIGHT = 900;
const EDGE = 24; // 사양 3: 화면 가장자리 약 24px

const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python), '가상환경 Python이 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

const dataDir = mkdtempSync(join(tmpdir(), 'moa-f15-data-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-f15-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-f15-results-'));
const report = { spec: 'docs/tasks/F15-calendar-swipe.md 1~7', base: BASE, width: WIDTH, checks: [], console: [], foreign_console: [], notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 9000) {
  const end = performance.now() + timeout;
  let last;
  while (performance.now() < end) { try { last = await action(); if (last) return last; } catch { /* 재시도 */ } await pause(80); }
  throw new Error(message);
}
async function portOpen() { try { await fetch(`${BASE}/api/auth/status`); return true; } catch { return false; } }

class CDP {
  constructor(socket) {
    this.ws = socket; this.next = 0; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener('message', ({ data }) => {
      const event = JSON.parse(data);
      if (event.id) {
        const p = this.pending.get(event.id); if (!p) return;
        this.pending.delete(event.id); clearTimeout(p.timer);
        if (event.error) p.reject(new Error(`CDP 오류: ${event.error.message}`)); else p.resolve(event.result);
      } else for (const cb of this.listeners.get(event.method) || []) cb(event.params);
    });
  }
  on(method, cb) { this.listeners.set(method, [...(this.listeners.get(method) || []), cb]); }
  send(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error(`CDP 시간 초과: ${method}`)); }, 12000);
      this.pending.set(id, { resolve: ok, reject: fail, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('페이지 평가 실패'); return r.result.value;
  }
}

let server, edge, cdp, serverExited = false, edgeExited = false, collectConsole = false;

// ---- 공개 DOM/접근성으로만 상태를 읽는다 ----
const STATE_JS = `(()=>{const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&!e.closest('[inert],[aria-hidden="true"]')};
  const name=e=>(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\\s+/g,' ');
  const pressed=[...document.querySelectorAll('[aria-pressed="true"],[aria-selected="true"],[aria-checked="true"],[aria-current]:not([aria-current="false"])')].filter(vis).map(name);
  return {hash:location.hash,pressed,busy:/확인 중|불러오는 중/.test(pressed.join('|')),
    overflow:Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-window.innerWidth};})()`;
async function state() { return cdp.eval(STATE_JS); }
function unitOf(s) {
  const u = s.pressed.filter((n) => ['일', '월', '년'].includes(n));
  assert.equal(u.length, 1, `일·월·년 중 선택된 단추가 하나가 아님: ${JSON.stringify(u)}`); return u[0];
}
const DAY_RE = '^(\\\\d{4})년\\\\s*(\\\\d{1,2})월\\\\s*(\\\\d{1,2})일';
const MONTH_RE = '^(?:\\\\d{4}년\\\\s*)?(\\\\d{1,2})월(?:$|,)';
const YEAR_RE = '^(\\\\d{4})년(?:$|,)';
// 보이는 칸(접근성 이름이 날짜·달·해)의 중심 좌표 목록
async function cells(kind) {
  const re = { day: DAY_RE, month: MONTH_RE, year: YEAR_RE }[kind];
  return cdp.eval(`(()=>{const re=new RegExp('${re}');const out=[];
    for(const e of document.querySelectorAll('button,[role=gridcell],a')){const n=(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\\s+/g,' ');
      const m=n.match(re);if(!m)continue;const r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0||e.closest('[inert],[aria-hidden="true"]'))continue;
      const sel=e.matches('[aria-pressed="true"],[aria-selected="true"],[aria-current="date"],[aria-current="true"]');
      out.push({name:n,m:[...m].slice(1),x:r.x+r.width/2,y:r.y+r.height/2,sel});}return out;})()`);
}
async function selectedDay() {
  const list = (await cells('day')).filter((c) => c.sel);
  assert.equal(list.length, 1, `선택된 날짜 칸이 하나가 아님(${list.length})`);
  return list[0].m.map(Number).join('-');
}
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(async () => {
    const quiet = await cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`);
    const s = await state(); return quiet && !s.busy;
  }, '전환·조회 미종료');
  await pause(120);
}
async function controlCenter(label) {
  const p = await cdp.eval(`(()=>{const l=[...document.querySelectorAll('button,[role=tab],[role=radio]')].filter(e=>(e.getAttribute('aria-label')||e.textContent||'').trim()===${JSON.stringify(label)}&&!e.closest('[inert]'));
    if(l.length!==1)return null;const r=l[0].getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  assert(p, `단추 "${label}"를 하나로 찾지 못함`); return p;
}
async function mouseClick({ x, y }) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x, y });
}
async function pressUnit(label, wait = true) { await mouseClick(await controlCenter(label)); if (wait) await settle(); }
async function tap({ x, y }) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
// 한 손가락 터치 밀기. extra: 중간에 두 번째 손가락을 더한다.
async function swipe(x0, y0, x1, y1, { steps = 8, second = null, secondAt = -1 } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }, ...(second && secondAt < 0 ? [{ ...second, id: 2 }] : [])] });
  for (let i = 1; i <= steps; i++) {
    const p = { x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps, id: 1 };
    const pts = [p];
    if (second && (secondAt < 0 || i >= secondAt)) pts.push({ x: second.x + (x1 - x0) * i / steps, y: second.y, id: 2 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function media(reduced) {
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
}
let loads = 0, ym = null;
// 매 검사 시작: 새 문서로 달력을 열고, 일 보기에서 표시 달의 10일을 고른다.
async function reset({ reduced = false } = {}) {
  await media(reduced);
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?f15=${++loads}#/calendar` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), '페이지 로드 실패');
  await until(async () => (await cdp.eval(`[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='일'&&!e.closest('[inert]'))`)), '일·월·년 단추 없음');
  await settle();
  if (unitOf(await state()) !== '일') await pressUnit('일');
  await cdp.eval('window.scrollTo(0,0)');
  const list = await cells('day');
  const count = {};
  for (const c of list) { const k = `${c.m[0]}-${c.m[1]}`; count[k] = (count[k] || 0) + 1; }
  ym = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0].split('-').map(Number);
  const ten = list.find((c) => Number(c.m[0]) === ym[0] && Number(c.m[1]) === ym[1] && c.m[2] === '10');
  assert(ten, '10일 칸 없음');
  await mouseClick(ten); await settle();
  assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-10`, '준비: 10일 선택 실패');
  await cdp.eval('window.__f15=[];');
}
// 방향(2026-11-30 반전, c6e84a6): 왼쪽 밀기 = 일→월→년(축소), 오른쪽 밀기 = 년→월→일(확대)
const zoomOut = (r, o) => swipe(r.right.x, r.y, r.left.x, r.y, o);
const zoomIn = (r, o) => swipe(r.left.x, r.y, r.right.x, r.y, o);
// 같은 줄에서 가장 왼쪽·오른쪽 칸(가장자리 24px 밖)
async function rowEnds(kind, avoid = null) {
  const list = (await cells(kind)).filter((c) => c.x > EDGE + 8 && c.x < WIDTH - EDGE - 8 && c.y > 40 && c.y < HEIGHT - 40);
  const rows = new Map();
  for (const c of list) { const k = Math.round(c.y / 6); rows.set(k, [...(rows.get(k) || []), c]); }
  const ok = [...rows.values()].filter((r) => r.length >= 3 && !(avoid && r.some(avoid))).sort((a, b) => b.length - a.length);
  assert(ok.length, `${kind} 판에서 쓸 줄을 찾지 못함`);
  const row = ok[0].sort((a, b) => a.x - b.x);
  return { left: row[0], right: row[row.length - 1], y: row[0].y };
}
async function expectUnchanged(before, label) {
  await settle(); const after = await state();
  assert.deepEqual(after, before, `${label}: 상태가 바뀜 ${JSON.stringify({ before, after })}`);
}
async function check(name, fn) {
  const t = performance.now();
  try { await fn(); report.checks.push({ name, result: '통과', ms: Math.round(performance.now() - t) }); }
  catch (e) {
    report.checks.push({ name, result: '실패', reason: e.message });
    try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `fail-${report.checks.length}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ }
  }
}

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  const env = { ...process.env, MOA_TEST_ROOT: ROOT, MOA_DATA_DIR: dataDir, MOA_UI_PORT: String(PORT), MOA_UI_OCR_TEXT: '', MOA_OCR: 'off', PYTHONDONTWRITEBYTECODE: '1' };
  for (const k of Object.keys(env)) if (k.startsWith('MOA_GITHUB')) delete env[k];
  server = spawn(python, [LAUNCHER], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
  server.on('exit', () => { serverExited = true; });
  await until(portOpen, '시험 서버 시작 실패', 30000);

  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    // 휴대폰 웹뷰에는 없는 데스크톱 브라우저의 가로 밀기 뒤로/앞으로 이동을 끈다(판 밖 밀기 시험이 페이지 이동으로 깨지지 않게).
    '--overscroll-history-navigation=0', '--disable-features=OverscrollHistoryNavigation', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  edge.on('exit', () => { edgeExited = true; });
  const cdpPort = await until(() => { const f = join(profile, 'DevToolsActivePort'); return existsSync(f) && Number(readFileSync(f, 'utf8').split('\n')[0]); }, 'Edge CDP 포트 없음', 15000);
  const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  cdp = new CDP(ws);
  for (const d of ['Page', 'Runtime', 'Network', 'Log', 'Debugger']) await cdp.send(`${d}.enable`);
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  cdp.on('Runtime.exceptionThrown', (p) => collectConsole && report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => collectConsole && ['error', 'assert'].includes(p.type) && report.console.push(`console.${p.type}: ${String(p.args?.[0]?.value ?? p.args?.[0]?.description ?? '').slice(0, 160)}`));
  cdp.on('Log.entryAdded', async ({ entry }) => {
    if (!collectConsole || entry.level !== 'error') return;
    const frame = entry.stackTrace?.callFrames?.[0];
    const url = entry.url || frame?.url || '';
    // 앱 출처의 파일이 아닌 스크립트(URL 없음 등)는 원문 앞부분을 남겨 출처를 가린다. 앱 오류로 세지 않는다.
    if (!url.startsWith(BASE)) {
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.split('\n').slice(Math.max(0, frame.lineNumber - 1), frame.lineNumber + 1).join(' ').slice(0, 200)).catch(() => '');
      const key = `${entry.source}|${frame?.scriptId}|${frame?.lineNumber}`;
      const seen = report.foreign_console.find((x) => x.key === key);
      if (seen) seen.count++; else report.foreign_console.push({ key, text: entry.text.slice(0, 100), url, line: frame?.lineNumber, source_head: head, count: 1 });
      return;
    }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 120)} @${url}`);
  });
  // 포인터 종류 기록(시험 장치가 실제로 touch 포인터를 만드는지 확인용)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__f15=[];for(const t of ['pointerdown','pointerup','pointercancel','click'])
    window.addEventListener(t,e=>{window.__f15&&window.__f15.push({t:e.type,pt:e.pointerType||'',trusted:e.isTrusted,inert:document.querySelectorAll('[inert]').length,
    anim:document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length})},true);` });

  // 합성 계정(같은 PC라 설정 코드 불필요). 비밀번호는 무작위이며 기록하지 않는다.
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  const account = { username: 'f15-test', password: randomBytes(12).toString('hex') };
  const status = await cdp.eval(`fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(account)})}).then(r=>r.status)`);
  assert.equal(status, 200, '합성 계정 만들기 실패');
  collectConsole = true;

  await check('시험 장치: 터치 밀기가 pointerType touch로 전달', async () => {
    await reset();
    const { left, right, y } = await rowEnds('day');
    await swipe(right.x, y, left.x, y); await settle();
    const log = await cdp.eval('window.__f15');
    assert(log.some((e) => e.t === 'pointerdown' && e.pt === 'touch' && e.trusted), `touch pointerdown 없음 ${JSON.stringify(log)}`);
  });
  await check('왼쪽 밀기: 일→월→년, 단추와 같은 주소·선택 상태', async () => {
    await reset();
    await pressUnit('월'); const btnMonth = await state(); await pressUnit('일');
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-10`, '단추 왕복 뒤 선택일 바뀜');
    let r = await rowEnds('day'); await zoomOut(r); await settle();
    const swMonth = await state(); assert.equal(unitOf(swMonth), '월'); assert.deepEqual(swMonth, btnMonth, '밀기와 단추의 결과(주소·선택)가 다름');
    await pressUnit('년'); const btnYear = await state(); await pressUnit('월');
    r = await rowEnds('month'); await zoomOut(r); await settle();
    const swYear = await state(); assert.equal(unitOf(swYear), '년'); assert.deepEqual(swYear, btnYear, '밀기와 단추의 결과(주소·선택)가 다름');
  });
  await check('오른쪽 밀기: 년→월→일, 단추와 같은 결과·고른 날 유지', async () => {
    await reset(); await pressUnit('년');
    await pressUnit('월'); const btnMonth = await state(); await pressUnit('년');
    let r = await rowEnds('year'); await zoomIn(r); await settle();
    const swMonth = await state(); assert.equal(unitOf(swMonth), '월'); assert.deepEqual(swMonth, btnMonth, '밀기와 단추의 결과가 다름');
    await pressUnit('일'); const btnDay = await state(); await pressUnit('월');
    r = await rowEnds('month'); await zoomIn(r); await settle();
    const swDay = await state(); assert.equal(unitOf(swDay), '일'); assert.deepEqual(swDay, btnDay, '밀기와 단추의 결과가 다름');
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-10`, '고른 날이 바뀜');
  });
  await check('전환은 기존 확대·축소 움직임 사용(움직임 줄이기 아님)', async () => {
    await reset();
    const r = await rowEnds('day'); await zoomOut(r);
    const running = await cdp.eval(`document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length`);
    await settle(); assert.equal(unitOf(await state()), '월');
    assert(running > 0, '밀기 직후 전환 움직임이 없음');
  });
  await check('움직임 줄이기: 밀기로 바로 바뀜', async () => {
    await reset({ reduced: true });
    const r = await rowEnds('day'); await zoomOut(r);
    await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const s = await state(); assert.equal(unitOf(s), '월', '움직임 줄이기에서 바로 바뀌지 않음');
    await media(false);
  });
  await check('끝 단계: 년에서 왼쪽, 일에서 오른쪽은 무반응(손 뗀 칸 누름 없음 포함)', async () => {
    await reset(); await pressUnit('년');
    let before = await state(); let r = await rowEnds('year');
    await zoomOut(r);
    const anim1 = await cdp.eval(`document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length`);
    await expectUnchanged(before, '년에서 왼쪽'); assert.equal(anim1, 0, '년 끝에서 움직임 발생');
    await pressUnit('일'); before = await state();
    r = await rowEnds('day', (c) => c.sel); // 선택일이 없는 줄에서 다른 날 칸 위로 끝냄
    await zoomIn(r);
    const anim2 = await cdp.eval(`document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length`);
    await expectUnchanged(before, '일에서 오른쪽'); assert.equal(anim2, 0, '일 끝에서 움직임 발생');
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-10`, '밀기 끝 칸이 눌림');
  });
  await check('밀기 뒤 손 뗀 칸 누름 없음(일→월, 월→일)', async () => {
    await reset();
    let r = await rowEnds('day', (c) => c.sel); await zoomOut(r); await settle();
    assert.equal(unitOf(await state()), '월', '월로 바뀌지 않음(손 뗀 날짜 칸이 눌렸을 수 있음)');
    const monthSel = (await cells('month')).find((c) => c.sel);
    r = await rowEnds('month', (c) => c.sel); await zoomIn(r); await settle();
    const s = await state(); assert.equal(unitOf(s), '일');
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-10`, `손 뗀 달 칸이 눌림(선택 달 ${monthSel?.name})`);
    report.notes.push(`밀기 중 window가 받은 click: ${(await cdp.eval('window.__f15')).filter((e) => e.t === 'click').length}건`);
  });
  await check('대조: 밀기 없이 터치 탭은 동작(시험 장치 확인)', async () => {
    await reset();
    const twelve = (await cells('day')).find((c) => Number(c.m[0]) === ym[0] && Number(c.m[1]) === ym[1] && c.m[2] === '12');
    await tap(twelve); await settle();
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-12`, '밀기 없이도 탭이 동작하지 않음(시험 장치 문제)');
  });
  for (const [label, kind] of [['일 끝 무반응 밀기', 'end'], ['일→월 밀기 뒤 달 칸', 'month'], ['일→월→일 왕복 밀기 뒤 날짜 칸', 'round']]) {
    await check(`밀기 다음의 정상 누름(터치 탭)은 동작: ${label}`, async () => {
      await reset();
      let r;
      if (kind === 'end') { r = await rowEnds('day', (c) => c.sel); await zoomIn(r); await settle(); }
      if (kind !== 'end') { r = await rowEnds('day'); await zoomOut(r); await settle(); assert.equal(unitOf(await state()), '월'); }
      if (kind === 'round') { r = await rowEnds('month'); await zoomIn(r); await settle(); assert.equal(unitOf(await state()), '일'); }
      await pause(400);
      await cdp.eval('window.__f15=[]');
      if (kind === 'month') {
        const m = (await cells('month')).find((c) => !c.sel);
        await tap(m); await settle();
        const first = unitOf(await state());
        if (first !== '일') {
          await tap(m); await settle();
          throw new Error(`밀기 뒤 첫 탭이 막힘(두 번째 탭 뒤 단계: ${unitOf(await state())}, click ${(await cdp.eval('window.__f15')).filter((e) => e.t === 'click').length}건)`);
        }
        return;
      }
      const twelve = (await cells('day')).find((c) => Number(c.m[0]) === ym[0] && Number(c.m[1]) === ym[1] && c.m[2] === '12');
      await tap(twelve); await settle();
      const first = await selectedDay();
      if (first !== `${ym[0]}-${ym[1]}-12`) {
        await tap(twelve); await settle();
        throw new Error(`밀기 뒤 첫 탭이 막힘(두 번째 탭 뒤 선택일 ${await selectedDay()}, click ${(await cdp.eval('window.__f15')).filter((e) => e.t === 'click').length}건)`);
      }
    });
  }
  for (const [label, mode] of [['대조: 판 밖(일·월·년 단추 줄) 빠른 가로 밀기 뒤 탭', 'outside'], ['대조: 멈췄다 뗀 느린 밀기(관성 없음) 뒤 탭', 'slow'], ['대조: 밀기 1.5초 뒤 탭', 'late']]) {
    await check(label, async () => {
      await reset();
      if (mode === 'outside') {
        const btn = await controlCenter('일');
        await swipe(280, btn.y, 60, btn.y); await settle();
        assert.equal(unitOf(await state()), '일', '단추 줄 밀기로 단계가 바뀜');
      } else {
        const r = await rowEnds('day', (c) => c.sel);
        if (mode === 'slow') {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.left.x, y: r.y, id: 1 }] });
          for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: r.left.x + (r.right.x - r.left.x) * i / 8, y: r.y, id: 1 }] });
          await pause(400);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else await zoomIn(r);
        await settle();
      }
      await pause(mode === 'late' ? 1500 : 400);
      const twelve = (await cells('day')).find((c) => Number(c.m[0]) === ym[0] && Number(c.m[1]) === ym[1] && c.m[2] === '12');
      await tap(twelve); await settle();
      assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-12`, '첫 탭이 막힘');
    });
  }
  await check('가장자리 24px 안에서 시작한 밀기 무시(바로 밖은 동작)', async () => {
    await reset(); await pressUnit('월'); const before = await state(); const m = await rowEnds('month');
    await swipe(10, m.y, 200, m.y); await expectUnchanged(before, '왼쪽 가장자리 시작');
    await swipe(WIDTH - 10, m.y, WIDTH - 200, m.y); await expectUnchanged(before, '오른쪽 가장자리 시작');
    const hit = await cdp.eval(`[${10},${WIDTH - 10}].map(x=>{const e=document.elementFromPoint(x,${m.y});return e?e.tagName+'.'+(e.className||'')+(e.closest('[role=grid],table')?'(격자 안)':''):null;})`);
    report.notes.push(`가장자리 시작점의 요소: ${JSON.stringify(hit)}`);
    await swipe(40, m.y, 240, m.y); await settle();
    assert.equal(unitOf(await state()), '일', '가장자리 바로 밖(40px) 시작 밀기가 동작하지 않음');
  });
  await check('짧은 움직임(30px)·세로 위주 움직임 무시, 기준 넘는 비스듬한 밀기는 동작', async () => {
    await reset(); const before = await state(); const r = await rowEnds('day'); const cx = WIDTH / 2;
    await swipe(cx + 15, r.y, cx - 15, r.y); await expectUnchanged(before, '30px 밀기');
    await swipe(cx + 40, r.y, cx - 40, r.y + 70); await cdp.eval('window.scrollTo(0,0)'); await expectUnchanged(before, '가로80·세로70 밀기');
    await swipe(cx + 20, r.y - 60, cx - 20, r.y + 60); await cdp.eval('window.scrollTo(0,0)'); await expectUnchanged(before, '세로 밀기');
    await swipe(cx + 50, r.y, cx - 50, r.y + 20); await settle();
    assert.equal(unitOf(await state()), '월', '가로100·세로20 밀기가 동작하지 않음');
  });
  await check('두 손가락 무시(처음부터·도중에 더함)', async () => {
    await reset(); const before = await state(); const r = await rowEnds('day');
    await zoomOut(r, { second: { x: r.right.x, y: r.y - 60 } }); await expectUnchanged(before, '두 손가락 동시');
    await zoomOut(r, { second: { x: r.right.x, y: r.y - 60 }, secondAt: 3 }); await expectUnchanged(before, '도중에 두 번째 손가락');
  });
  await check('마우스 끌기는 대상 아님', async () => {
    await reset(); const before = await state(); const r = await rowEnds('day');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: r.right.x, y: r.y });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: r.right.x + (r.left.x - r.right.x) * i / 8, y: r.y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: r.left.x, y: r.y });
    await settle(); const after = await state();
    assert.equal(unitOf(after), '일', '마우스 끌기로 단계가 바뀜');
  });
  await check('판 밖(단추 줄·아래 상세/종합)에서 시작한 밀기 무시', async () => {
    await reset(); let before = await state();
    const btn = await controlCenter('일');
    await swipe(280, btn.y, 60, btn.y); await expectUnchanged(before, '일·월·년 단추 줄');
    const below = await cdp.eval(`(()=>{const h=[...document.querySelectorAll('h2,h3,[role=heading]')].filter(e=>{const r=e.getBoundingClientRect();return r.height>0&&!e.closest('[inert]')&&/이날|종합|거래|캡처/.test(e.textContent)});
      for(const e of h){e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2,t:e.textContent.trim().slice(0,30)};}return null;})()`);
    assert(below, '아래 상세/종합 제목을 찾지 못함');
    report.notes.push(`판 밖 시작(아래): "${below.t}"`);
    await swipe(280, below.y, 60, below.y); await cdp.eval('window.scrollTo(0,0)'); await expectUnchanged(before, '아래 상세');
    await pressUnit('월'); before = await state();
    const sum = await cdp.eval(`(()=>{const e=[...document.querySelectorAll('h2,h3,[role=heading]')].find(e=>/종합$/.test(e.textContent.trim())&&!e.closest('[inert]'));
      if(!e)return null;e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return {y:r.y+r.height/2};})()`);
    assert(sum, '월 종합 제목 없음');
    await swipe(280, sum.y, 60, sum.y); await cdp.eval('window.scrollTo(0,0)'); await expectUnchanged(before, '월 종합 카드');
  });
  await check('전환 중(움직임 진행 중) 들어온 밀기 무시', async () => {
    let tried = 0, hit = false;
    for (; tried < 8 && !hit; tried++) {
      await reset();
      const r = await rowEnds('day'); const btn = await controlCenter('월');
      await cdp.eval('window.__f15=[]');
      await mouseClick(btn);
      const under = await cdp.eval(`[${r.right.x},${r.left.x}].map(x=>{const e=document.elementFromPoint(x,${r.y});return e?e.tagName+'.'+String(e.className||'').slice(0,30)+(e.closest('[inert]')?'(inert)':''):null;})`);
      await zoomOut(r, { steps: 3 });
      const log = await cdp.eval('window.__f15');
      const down = log.find((e) => e.t === 'pointerdown' && e.pt === 'touch');
      await settle();
      report.notes.push(`전환 중 밀기 시도 ${tried + 1}: pointerdown ${down ? `움직임 ${down.anim}·inert ${down.inert}` : '없음'}, 시작·끝점 요소 ${JSON.stringify(under)}, 이벤트 ${log.map((e) => e.t).join(',')}`);
      if (!down || (down.anim === 0)) continue; // 움직임이 이미 끝난 뒤 들어간 시도는 판정하지 않음
      hit = true;
      report.notes.push(`전환 중 밀기 시점: 진행 중 움직임 ${down.anim}개, inert 요소 ${down.inert}개`);
      assert.equal(unitOf(await state()), '월', '전환 중 밀기가 받아들여짐(년으로 감)');
    }
    assert(hit, `전환 중에 밀기를 넣지 못함(${tried}회 시도) — 판정 불가`);
  });
  // F19(main d659626): 거래/사진·기록일/업로드일 전환이 없어졌다. 예전 '사진 보기·업로드일 기준에서도 밀기 결과가 단추와 같음'을 대신해
  // 전환이 없음과, 예전 주소(view=photos&basis=upload)로 같은 날짜를 열어도 밀기 결과가 단추와 같음을 본다(F19: 예전 쿼리는 무시하고 같은 날짜·단계).
  await check('F19: 거래/사진·기록일/업로드일 전환 없음, 예전 주소(view=photos&basis=upload)로 열어도 같은 날짜이고 밀기 결과가 단추와 같음', async () => {
    await reset();
    const day = await selectedDay();
    const [y, m, d] = day.split('-').map(Number);
    const origin = await cdp.eval('performance.timeOrigin');
    await cdp.send('Page.navigate', { url: `${BASE}/?f15=${++loads}#/calendar?date=${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}&view=photos&basis=upload` });
    await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), '예전 주소 로드 실패');
    await until(async () => (await cdp.eval(`[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='일'&&!e.closest('[inert]'))`)), '일·월·년 단추 없음');
    await settle();
    const labels = await cdp.eval(`[...document.querySelectorAll('button,[role=tab],[role=radio],a')].filter(e=>!e.closest('[inert]')&&e.getBoundingClientRect().width>0).map(e=>(e.getAttribute('aria-label')||e.textContent).trim())`);
    assert.deepEqual(labels.filter((l) => ['거래', '사진', '기록일', '업로드일'].includes(l)), [], '거래/사진·기록일/업로드일 전환이 남아 있음');
    assert.equal(unitOf(await state()), '일', '예전 주소로 연 단계가 일 보기가 아님');
    assert.equal(await selectedDay(), day, '예전 주소로 연 날짜가 같은 날이 아님');
    // 첫 왕복으로 주소를 앱이 정리한 꼴로 맞춘 뒤 비교한다(예전 쿼리가 남은 첫 주소와 비교하지 않음).
    await pressUnit('월'); await pressUnit('일');
    const base = await state();
    await pressUnit('월'); const btn = await state(); await pressUnit('일');
    assert.deepEqual(await state(), base, '단추 왕복 뒤 상태가 다름');
    const r = await rowEnds('day'); await zoomOut(r); await settle();
    const sw = await state(); assert.deepEqual(sw, btn, '예전 주소로 연 달력에서 밀기와 단추 결과가 다름');
    report.notes.push(`예전 주소로 연 뒤 월 보기 주소: ${sw.hash}`);
  });
  await check('가로로 밀다 세로로 꺾어도 화면이 깨지지 않음(그 뒤 단추·밀기·탭 정상)', async () => {
    await reset(); const r = await rowEnds('day'); const rest = await cdp.eval(`document.querySelectorAll('[inert]').length`);
    const before = await state();
    const tf0 = await cdp.eval(`(()=>{const out=[];const c=[...document.querySelectorAll('button,[role=gridcell]')].find(e=>/일/.test(e.getAttribute('aria-label')||''));let e=c;while(e&&e!==document.body){out.push(getComputedStyle(e).transform+'|'+getComputedStyle(e).opacity);e=e.parentElement;}return out;})()`);
    // 가로 80px 뒤 세로 160px로 꺾기(최종 비율은 세로 위주) → 단계는 그대로여야 한다.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 270, y: r.y, id: 1 }] });
    for (let i = 1; i <= 4; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 270 - 20 * i, y: r.y, id: 1 }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 190, y: r.y - 20 * i, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(); await cdp.eval('window.scrollTo(0,0)'); await settle();
    const after = await state();
    assert.equal(unitOf(after), unitOf(before), '꺾인 밀기로 단계가 바뀜');
    assert.equal(after.hash, before.hash, '꺾인 밀기로 주소가 바뀜');
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-10`, '꺾인 밀기로 고른 날이 바뀜');
    assert.equal(await cdp.eval(`document.querySelectorAll('[inert]').length`), rest, 'inert가 남음(판 조작 불가 상태)');
    assert(after.overflow <= 0, `가로 넘침 ${after.overflow}px`);
    const tfJS = `(()=>{const out=[];const c=[...document.querySelectorAll('button,[role=gridcell]')].find(e=>/일/.test(e.getAttribute('aria-label')||''));let e=c;while(e&&e!==document.body){out.push(getComputedStyle(e).transform+'|'+getComputedStyle(e).opacity);e=e.parentElement;}return out;})()`;
    assert.deepEqual(await cdp.eval(tfJS), tf0, '조작 뒤 판의 변형·투명도가 조작 전과 다름(전환 잔상)');
    // 가로 150px 뒤 살짝(30px) 세로로 꺾기 → 가로 위주라 밀기로 인정되어도 화면은 정상이어야 한다.
    await swipe(270, r.y, 120, r.y - 30); await settle(); await cdp.eval('window.scrollTo(0,0)'); await settle();
    const bent = unitOf(await state()); report.notes.push(`가로150·세로30 꺾기 뒤 단계: ${bent}`);
    assert(['일', '월'].includes(bent));
    if (bent === '월') await pressUnit('일');
    const r2 = await rowEnds('day'); await zoomOut(r2); await settle();
    assert.equal(unitOf(await state()), '월', '꺾인 밀기 뒤 정상 밀기가 동작하지 않음');
    await pause(400); const m = (await cells('month')).find((c) => !c.sel); await tap(m); await settle();
    assert.equal(unitOf(await state()), '일', '꺾인 밀기 뒤 탭이 동작하지 않음');
  });
  await check('판 위에서 시작한 세로 밀기로 페이지가 세로 스크롤됨(단계 그대로)', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 560, deviceScaleFactor: 2, mobile: true });
    try {
      await reset(); const before = await state();
      const can = await cdp.eval('document.scrollingElement.scrollHeight - window.innerHeight');
      assert(can > 150, `시험 준비: 스크롤할 길이 부족(${can}px)`);
      const r = await rowEnds('day');
      const y0 = await cdp.eval('window.scrollY');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: WIDTH / 2, y: r.y, id: 1 }] });
      for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: WIDTH / 2 + (i % 2), y: r.y - 15 * i, id: 1 }] });
      await pause(200);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settle();
      const y1 = await cdp.eval('window.scrollY');
      report.notes.push(`판 위 세로 밀기 스크롤: ${y0} → ${y1}px (손가락 150px 이동)`);
      assert(y1 - y0 >= 100, `판 위 세로 밀기로 스크롤되지 않음(${y0}→${y1})`);
      const after = await state(); assert.equal(unitOf(after), unitOf(before), '세로 밀기로 단계가 바뀜'); assert.equal(after.hash, before.hash);
      // 대조: 판 밖(단추 줄)에서 시작한 같은 세로 밀기도 스크롤됨
      await cdp.eval('window.scrollTo(0,0)'); await settle();
      const btn = await controlCenter('일');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: btn.x, y: btn.y + 200 > 540 ? btn.y : btn.y, id: 1 }] });
      for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: btn.x, y: btn.y - 15 * i, id: 1 }] });
      await pause(200); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await settle();
      report.notes.push(`대조(단추 줄 세로 밀기) 스크롤: 0 → ${await cdp.eval('window.scrollY')}px`);
    } finally { await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: true }); }
  });
  await check('390px 폭 가로 넘침 없음(일·월·년)', async () => {
    await reset();
    for (const u of ['일', '월', '년']) { if (unitOf(await state()) !== u) await pressUnit(u); const s = await state(); assert(s.overflow <= 0, `${u} 보기 가로 넘침 ${s.overflow}px`); }
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, 'f15-390-year.png'), Buffer.from(data, 'base64'));
  });
  await check('콘솔 오류·예외 없음', async () => { assert.deepEqual(report.console, [], '콘솔 오류 발생'); });
} catch (e) {
  report.checks.push({ name: '준비', result: '실패', reason: e.message });
} finally {
  if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.ws.close(); }
  for (let i = 0; i < 30 && edge && !edgeExited; i++) await pause(100);
  if (edge && !edgeExited) edge.kill();
  if (server && !serverExited) server.kill();
  for (let i = 0; i < 50 && server && !serverExited; i++) await pause(100);
  report.server_stopped = !(await portOpen());
  for (const dir of [profile, dataDir]) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.notes.push(`임시 폴더 정리 필요: ${dir}`); } }
  const failed = report.checks.filter((c) => c.result !== '통과').length;
  report.summary = `${report.checks.length - failed}개 통과, ${failed}개 실패`;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
