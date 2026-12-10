// 달력 가로 밀기 독립 UI 점검(0.24.1, 앱 제보 60. 예전 F15 단계 밀기 점검을 새 동작으로 바꿨다). 기준은 docs/api-contract.md 0.24.1 절.
//   일 판 = 이전·다음 달, 월 판 = 이전·다음 해, 년 판 = 이전·다음 10년, 누적 = 밀기 없음. 왼쪽으로 밀면 다음.
//   ‹ › 단추와 같은 결과, 짧게 밀면 제자리, 막힌 끝에서는 무반응, 세로 드래그·날짜 탭은 그대로, 단계(일·월·년·누적)는 단추로만 바꾼다.
// 구현 내부(클래스·변수·전용 CSS)를 참조하지 않는다. 터치 포인터(pointerType touch)는 CDP 터치 입력으로 흉내 낸다.
// 실행(헤드리스 슬롯 배정 후에만): node tests/check_calendar_swipe.mjs
//   (MOA_TEST_ROOT=후보 트리, MOA_TEST_PYTHON=python, MOA_TEST_TMP=임시 폴더를 만들 곳(기본 OS 임시 폴더), MOA_F15_PORT=8771~8779)
// 이 스크립트가 임시 MOA_DATA_DIR로 127.0.0.1:8772 시험 서버를 직접 띄우고, 끝나면 서버·Edge·임시 폴더를 모두 정리한다.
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

const TMP = process.env.MOA_TEST_TMP ? resolve(process.env.MOA_TEST_TMP) : tmpdir();
const dataDir = mkdtempSync(join(TMP, 'moa-f15-data-'));
const profile = mkdtempSync(join(TMP, 'moa-f15-edge-'));
const output = mkdtempSync(join(TMP, 'moa-f15-results-'));
const report = { spec: 'docs/api-contract.md 0.24.1', base: BASE, width: WIDTH, checks: [], console: [], foreign_console: [], notes: [], output };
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
// 달력을 새 문서로 연다(주소 뒤 query는 #/calendar? 다음에 붙인다).
async function openCalendar(query = '') {
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?f15=${++loads}#/calendar${query ? `?${query}` : ''}` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), '페이지 로드 실패');
  await until(async () => (await cdp.eval(`[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='일'&&!e.closest('[inert]'))`)), '일·월·년 단추 없음');
  await settle();
}
// 매 검사 시작: 새 문서로 달력을 열고, 일 보기에서 표시 달의 10일을 고른다. date를 주면 그 날짜로 연다.
async function reset({ reduced = false, date = '' } = {}) {
  await media(reduced);
  await openCalendar(date ? `date=${date}` : '');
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
// 방향: 왼쪽으로 밀면 다음 기간, 오른쪽으로 밀면 이전 기간(‹ › 단추와 같음).
const swipeNext = (r, o) => swipe(r.right.x, r.y, r.left.x, r.y, o);
const swipePrev = (r, o) => swipe(r.left.x, r.y, r.right.x, r.y, o);
// 지금 판의 기간 제목(‹ 와 › 사이 글자). 일·월·년 판의 '이전 달·해·10년' 단추 옆 글자로 읽는다. 누적은 ''.
const TITLE_JS = `(()=>{const b=[...document.querySelectorAll('button[aria-label="이전 달"],button[aria-label="이전 해"],button[aria-label="이전 10년"]')].find(e=>!e.closest('[inert]')&&e.getBoundingClientRect().width>0);
  return b?b.parentElement.textContent.replace(/[‹›]|오늘/g,'').trim():'';})()`;
async function snap() { return { s: await state(), title: await cdp.eval(TITLE_JS) }; }
// 판(첫 날짜·달·해 칸) 둘레 요소들의 변형·투명도. 밀기 뒤 잔상이 없는지 본다.
const TF_JS = `(()=>{const out=[];const c=[...document.querySelectorAll('button,[role=gridcell]')].find(e=>/\\d+(일|월|년)/.test(e.getAttribute('aria-label')||e.textContent||'')&&!e.closest('[inert]'));let e=c;while(e&&e!==document.body){out.push(getComputedStyle(e).transform+'|'+getComputedStyle(e).opacity);e=e.parentElement;}return out;})()`;
async function boardText() { return cdp.eval(`document.querySelector('main')?.innerText||document.body.innerText`); }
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
  // 처음 한 번 뜨는 밀기 안내 알림이 판·탭을 가리지 않게 이미 본 것으로 둔다.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('moa-swipe-hint','1')}catch{}` });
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
  for (const [unit, kind, prevName, nextName] of [['일', 'day', '이전 달', '다음 달'], ['월', 'month', '이전 해', '다음 해'], ['년', 'year', '이전 10년', '다음 10년']]) {
    await check(`${unit}: 왼쪽 밀기 = ${nextName}, 오른쪽 밀기 = ${prevName}(단추와 같은 결과, 단계 그대로)`, async () => {
      await reset();
      if (unit !== '일') await pressUnit(unit);
      const start = await snap();
      await pressUnit(nextName); const btnNext = await snap(); await pressUnit(prevName);
      assert.deepEqual(await snap(), start, '단추 왕복 뒤 상태가 다름');
      assert.notEqual(btnNext.title, start.title, `${nextName} 단추로 기간이 바뀌지 않음`);
      let r = await rowEnds(kind); await swipeNext(r); await settle();
      const swNext = await snap();
      assert.equal(unitOf(swNext.s), unit, '밀기로 단계가 바뀜');
      assert.deepEqual(swNext, btnNext, '왼쪽 밀기와 다음 단추 결과가 다름');
      r = await rowEnds(kind); await swipePrev(r); await settle();
      assert.deepEqual(await snap(), start, '오른쪽 밀기와 이전 단추 결과가 다름');
    });
  }
  await check('누적: 기간 이동이 없어 밀기도 무반응', async () => {
    await reset(); await pressUnit('누적');
    const before = await state(); const text = await boardText();
    await swipe(320, 400, 90, 400); await swipe(90, 400, 320, 400);
    await expectUnchanged(before, '누적 밀기');
    assert.equal(await boardText(), text, '누적 화면 내용이 바뀜');
  });
  await check('짧은 움직임(30px)은 제자리로 돌아옴(판 변형 잔상 없음)', async () => {
    await reset(); const before = await snap(); const tf0 = await cdp.eval(TF_JS); const r = await rowEnds('day'); const cx = WIDTH / 2;
    const x0 = (await cells('day')).find((c) => c.sel).x;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx + 15, y: r.y, id: 1 }] });
    for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx + 15 - 5 * i, y: r.y, id: 1 }] }); await pause(40); }
    const moving = (await cells('day')).find((c) => c.sel).x;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle();
    assert(x0 - moving >= 10, `밀기 중 판이 손가락을 따라 움직이지 않음(${x0}→${moving})`);
    assert.deepEqual(await snap(), before, '짧은 밀기로 기간이 바뀜');
    assert.deepEqual(await cdp.eval(TF_JS), tf0, '짧은 밀기 뒤 판이 제자리로 돌아오지 않음');
  });
  await check('끝에서 멈춤: 단추가 막힌 쪽으로 밀면 무반응', async () => {
    await reset({ date: '9999-12-10' });
    assert.equal(await cdp.eval(`document.querySelector('[aria-label="다음 달"]').disabled`), true, '시험 준비: 9999년 12월에서 다음 달 단추가 막혀 있지 않음');
    let before = await snap(); let r = await rowEnds('day');
    await swipeNext(r); await settle();
    assert.deepEqual(await snap(), before, '9999년 12월에서 다음 달로 넘어감');
    await pressUnit('년');
    assert.equal(await cdp.eval(`[...document.querySelectorAll('[aria-label="다음 10년"]')].find(e=>!e.closest('[inert]')).disabled`), true, '시험 준비: 다음 10년 단추가 막혀 있지 않음');
    before = await snap(); r = await rowEnds('year');
    await swipeNext(r); await settle();
    assert.deepEqual(await snap(), before, '마지막 10년에서 다음으로 넘어감');
    r = await rowEnds('year'); await swipePrev(r); await settle();
    assert.notEqual((await snap()).title, before.title, '반대쪽(이전 10년)은 넘어가야 함');
  });
  await check('넘길 때 움직임 사용, 움직임 줄이기면 바로 바뀜', async () => {
    await reset();
    const start = (await snap()).title;
    let r = await rowEnds('day'); await swipeNext(r);
    const running = await cdp.eval(`document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length`);
    await settle();
    assert.notEqual((await snap()).title, start, '밀기로 넘어가지 않음');
    assert(running > 0, '밀기 직후 넘기는 움직임이 없음');
    await reset({ reduced: true });
    const t0 = (await snap()).title;
    r = await rowEnds('day'); await swipeNext(r);
    await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const running2 = await cdp.eval(`document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length`);
    assert.notEqual((await snap()).title, t0, '움직임 줄이기에서 바로 바뀌지 않음');
    assert.equal(running2, 0, '움직임 줄이기인데 움직임이 남음');
    await media(false);
  });
  await check('밀기 뒤 손 뗀 칸 누름 없음(고른 날 그대로)', async () => {
    await reset();
    await pressUnit('이전 달'); const btnPrev = await snap(); await pressUnit('다음 달');
    await cdp.eval('window.__f15=[]');
    const r = await rowEnds('day', (c) => c.sel); await swipePrev(r); await settle();
    assert.deepEqual(await snap(), btnPrev, '밀기 결과가 이전 달 단추와 다름(손 뗀 날짜 칸이 눌렸을 수 있음)');
    report.notes.push(`밀기 중 window가 받은 click: ${(await cdp.eval('window.__f15')).filter((e) => e.t === 'click').length}건`);
  });
  await check('넘기는 움직임 중 다른 화면으로 가면 그 화면 주소를 달력으로 덮지 않음', async () => {
    await reset();
    const r = await rowEnds('day');
    await swipeNext(r);
    await cdp.eval(`location.hash='#/'`);
    await pause(900);
    const s = await state();
    assert.equal(s.hash, '#/', `떠난 뒤 주소가 바뀜(${s.hash})`);
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[aria-label="이전 달"]'))`), false, '달력 화면이 다시 그려짐');
  });
  await check('날짜 칸 터치 탭은 그대로 동작', async () => {
    await reset();
    const twelve = (await cells('day')).find((c) => Number(c.m[0]) === ym[0] && Number(c.m[1]) === ym[1] && c.m[2] === '12');
    await tap(twelve); await settle();
    assert.equal(await selectedDay(), `${ym[0]}-${ym[1]}-12`, '탭으로 날짜가 골라지지 않음');
  });
  for (const [label, kind] of [['끝에서 무반응 밀기', 'end'], ['다음 달 밀기', 'next'], ['다음·이전 왕복 밀기', 'round']]) {
    await check(`밀기 다음의 첫 터치 탭도 동작: ${label}`, async () => {
      await reset(kind === 'end' ? { date: '9999-12-10' } : {});
      const r = await rowEnds('day');
      await swipeNext(r); await settle();
      if (kind === 'round') { await swipePrev(await rowEnds('day')); await settle(); }
      await pause(400);
      const shown = await snap();
      const m = shown.title.match(/(\d{4})년\s*(\d{1,2})월/).slice(1).map(Number);
      const twelve = (await cells('day')).find((c) => Number(c.m[0]) === m[0] && Number(c.m[1]) === m[1] && c.m[2] === '12');
      await tap(twelve); await settle();
      assert.equal(await selectedDay(), `${m[0]}-${m[1]}-12`, '밀기 뒤 첫 탭이 막힘');
    });
  }
  await check('단계는 단추로만: 일·월·년 판에서 길게 밀어도 단계 그대로', async () => {
    await reset();
    for (const [u, kind] of [['일', 'day'], ['월', 'month'], ['년', 'year']]) {
      if (unitOf(await state()) !== u) await pressUnit(u);
      await swipeNext(await rowEnds(kind)); await settle();
      assert.equal(unitOf(await state()), u, `${u} 판 밀기로 단계가 바뀜`);
      await swipePrev(await rowEnds(kind)); await settle();
      assert.equal(unitOf(await state()), u, `${u} 판 밀기로 단계가 바뀜`);
    }
  });
  await check('가장자리 24px 안에서 시작한 밀기 무시(바로 밖은 동작)', async () => {
    await reset(); await pressUnit('월'); const before = await snap(); const m = await rowEnds('month');
    await swipe(10, m.y, 200, m.y); await settle(); assert.deepEqual(await snap(), before, '왼쪽 가장자리 시작');
    await swipe(WIDTH - 10, m.y, WIDTH - 200, m.y); await settle(); assert.deepEqual(await snap(), before, '오른쪽 가장자리 시작');
    await swipe(WIDTH - 40, m.y, WIDTH - 240, m.y); await settle();
    assert.notEqual((await snap()).title, before.title, '가장자리 바로 밖(40px) 시작 밀기가 동작하지 않음');
  });
  await check('세로 위주 움직임 무시, 기준 넘는 비스듬한 밀기는 동작', async () => {
    await reset(); const before = await snap(); const r = await rowEnds('day'); const cx = WIDTH / 2;
    await swipe(cx + 40, r.y, cx - 40, r.y + 70); await cdp.eval('window.scrollTo(0,0)'); await settle(); assert.deepEqual(await snap(), before, '가로80·세로70 밀기');
    await swipe(cx + 20, r.y - 60, cx - 20, r.y + 60); await cdp.eval('window.scrollTo(0,0)'); await settle(); assert.deepEqual(await snap(), before, '세로 밀기');
    await swipe(cx + 50, r.y, cx - 50, r.y + 20); await settle();
    assert.notEqual((await snap()).title, before.title, '가로100·세로20 밀기가 동작하지 않음');
  });
  await check('두 손가락 무시(처음부터·도중에 더함)', async () => {
    await reset(); const before = await snap(); const r = await rowEnds('day');
    await swipeNext(r, { second: { x: r.right.x, y: r.y - 60 } }); await settle(); assert.deepEqual(await snap(), before, '두 손가락 동시');
    await swipeNext(r, { second: { x: r.right.x, y: r.y - 60 }, secondAt: 3 }); await settle(); assert.deepEqual(await snap(), before, '도중에 두 번째 손가락');
  });
  await check('마우스 끌기는 대상 아님', async () => {
    await reset(); const before = await snap(); const r = await rowEnds('day');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: r.right.x, y: r.y });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: r.right.x + (r.left.x - r.right.x) * i / 8, y: r.y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: r.left.x, y: r.y });
    await settle();
    assert.equal((await snap()).title, before.title, '마우스 끌기로 기간이 바뀜');
  });
  await check('판 밖(단추 줄·아래 상세/종합)에서 시작한 밀기 무시', async () => {
    await reset(); let before = await snap();
    const btn = await controlCenter('일');
    await swipe(280, btn.y, 60, btn.y); await settle(); assert.deepEqual(await snap(), before, '일·월·년 단추 줄');
    const below = await cdp.eval(`(()=>{const h=[...document.querySelectorAll('h2,h3,[role=heading]')].filter(e=>{const r=e.getBoundingClientRect();return r.height>0&&!e.closest('[inert]')&&/이날|종합|거래|캡처/.test(e.textContent)});
      for(const e of h){e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2,t:e.textContent.trim().slice(0,30)};}return null;})()`);
    assert(below, '아래 상세/종합 제목을 찾지 못함');
    report.notes.push(`판 밖 시작(아래): "${below.t}"`);
    await swipe(280, below.y, 60, below.y); await cdp.eval('window.scrollTo(0,0)'); await settle(); assert.deepEqual(await snap(), before, '아래 상세');
  });
  await check('단계 전환 움직임 중 들어온 밀기 무시', async () => {
    let tried = 0, hit = false;
    for (; tried < 8 && !hit; tried++) {
      await reset();
      await pressUnit('월'); const expected = (await snap()).title; await pressUnit('일');
      const r = await rowEnds('day'); const btn = await controlCenter('월');
      await cdp.eval('window.__f15=[]');
      await mouseClick(btn);
      await swipeNext(r, { steps: 3 });
      const log = await cdp.eval('window.__f15');
      const down = log.find((e) => e.t === 'pointerdown' && e.pt === 'touch');
      await settle();
      if (!down || down.anim === 0) continue;
      hit = true;
      report.notes.push(`전환 중 밀기 시점: 진행 중 움직임 ${down.anim}개, inert 요소 ${down.inert}개`);
      const after = await snap();
      assert.equal(unitOf(after.s), '월', '전환 중 밀기로 단계가 바뀜');
      assert.equal(after.title, expected, '전환 중 밀기로 기간이 바뀜');
    }
    assert(hit, `전환 중에 밀기를 넣지 못함(${tried}회 시도) — 판정 불가`);
  });
  await check('F19: 예전 주소(view=photos&basis=upload)로 열어도 같은 날짜이고 밀기 결과가 단추와 같음', async () => {
    await reset();
    const day = await selectedDay();
    const [y, m, d] = day.split('-').map(Number);
    await openCalendar(`date=${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}&view=photos&basis=upload`);
    const labels = await cdp.eval(`[...document.querySelectorAll('button,[role=tab],[role=radio],a')].filter(e=>!e.closest('[inert]')&&e.getBoundingClientRect().width>0).map(e=>(e.getAttribute('aria-label')||e.textContent).trim())`);
    assert.deepEqual(labels.filter((l) => ['거래', '사진', '기록일', '업로드일'].includes(l)), [], '거래/사진·기록일/업로드일 전환이 남아 있음');
    assert.equal(unitOf(await state()), '일', '예전 주소로 연 단계가 일 보기가 아님');
    assert.equal(await selectedDay(), day, '예전 주소로 연 날짜가 같은 날이 아님');
    await pressUnit('다음 달'); await pressUnit('이전 달');
    const base = await snap();
    await pressUnit('다음 달'); const btn = await snap(); await pressUnit('이전 달');
    assert.deepEqual(await snap(), base, '단추 왕복 뒤 상태가 다름');
    await swipeNext(await rowEnds('day')); await settle();
    assert.deepEqual(await snap(), btn, '예전 주소로 연 달력에서 밀기와 단추 결과가 다름');
  });
  await check('가로로 밀다 세로로 꺾어도 화면이 깨지지 않음(그 뒤 밀기·탭 정상)', async () => {
    await reset(); const r = await rowEnds('day'); const rest = await cdp.eval(`document.querySelectorAll('[inert]').length`);
    const before = await snap(); const tf0 = await cdp.eval(TF_JS);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 270, y: r.y, id: 1 }] });
    for (let i = 1; i <= 4; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 270 - 5 * i, y: r.y, id: 1 }] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 250, y: r.y - 20 * i, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(); await cdp.eval('window.scrollTo(0,0)'); await settle();
    assert.deepEqual(await snap(), before, '꺾인 밀기로 기간·주소가 바뀜');
    assert.equal(await cdp.eval(`document.querySelectorAll('[inert]').length`), rest, 'inert가 남음(판 조작 불가 상태)');
    assert.deepEqual(await cdp.eval(TF_JS), tf0, '조작 뒤 판의 변형·투명도가 조작 전과 다름(잔상)');
    await swipe(270, r.y, 120, r.y - 30); await settle(); await cdp.eval('window.scrollTo(0,0)'); await settle();
    report.notes.push(`가로150·세로30 꺾기 뒤: ${(await snap()).title}`);
    assert.equal(unitOf(await state()), '일');
    assert.deepEqual(await cdp.eval(TF_JS), tf0, '넘긴 뒤 판의 변형·투명도 잔상');
    const now = (await snap()).title;
    await swipeNext(await rowEnds('day')); await settle();
    assert.notEqual((await snap()).title, now, '꺾인 밀기 뒤 정상 밀기가 동작하지 않음');
  });  await check('판 위에서 시작한 세로 밀기로 페이지가 세로 스크롤됨(단계 그대로)', async () => {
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
