// F18 앱 업데이트 알림 UI 점검(Claude 검증, 준비만 — 총괄 UI 슬롯에서 돈다). 기준: 계약 F18(main 877ff05) "대상과 앱 버전"·"화면"과
// "해석 확정"(main 6b7c9c1: 띠 문구 '새 앱 <판> 버전이 나왔습니다.', 앱 판별은 MaemaeMoaApp/ 토큰만, 토큰 없음·판 형식 깨짐이면
// 띠·설정 줄 모두 없음, 설치 안내는 받기를 누른 뒤 띠 안, 조회 결과 5분 재사용, 나중에는 그 판만 숨김).
// 조회 결과를 5분 다시 쓰므로, 홈을 열 때마다 페이지의 시계(Date)를 6분씩 앞으로 당겨 앞선 조회 결과가 다음 시험에 섞이지 않게 한다
// (서버·쿠키 시계는 그대로).
// 구현 내부(클래스·변수·저장소 키)를 보지 않고 공개 DOM·글자·링크 주소·내려받은 바이트만 본다. 사용자 에이전트는 CDP로 흉내 낸다.
// 실행: $env:MOA_TEST_ROOT='<후보 트리>'; $env:MOA_TEST_PYTHON='<python>'; node tests/check_f18_update_ui.mjs
//   임시 MOA_DATA_DIR·MOA_APK_DIR(지어낸 APK 바이트와 latest.json)로 127.0.0.1:8772(MOA_F18_UI_PORT, 8771~8779) 서버와 헤드리스 Edge를
//   스스로 띄우고, 끝나면 서버·Edge·자료·APK 폴더·프로필을 지운다. 결과는 TEMP moa-f18ui-results-*.
// 확인하지 않는 것: 실제 안드로이드 WebView·DownloadManager·설치 확인 화면(브라우저 내려받기로 대신 본다), 실제 APK.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const PORT = Number(process.env.MOA_F18_UI_PORT || 8772);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python), 'Python(MOA_TEST_PYTHON)이 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

// 사용자 에이전트(계약 "대상과 앱 버전", docs/tasks/apk-0.11.0-release.md)
const WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; SM-S921N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36';
const UA = {
  app: (v) => `${WEBVIEW} MaemaeMoaAndroid/1 MaemaeMoaApp/${v}`,
  tokenOnly: (v) => `${WEBVIEW} MaemaeMoaApp/${v}`,                              // 해석 확정: 앱 판별은 MaemaeMoaApp/ 토큰만 본다
  oldApp: `${WEBVIEW} MaemaeMoaAndroid/1`,                                       // 0.9.0 이하(앱 버전 토큰 없음)
  browser: WEBVIEW.replace('; wv', '').replace(' Version/4.0', ''),             // 일반 모바일 브라우저
};
const GUIDE = '내려받기가 끝나면 알림을 눌러 설치하세요. 처음 한 번은 \'이 출처 허용\'을 켜야 할 수 있습니다.';
const banner = (v) => `새 앱 ${v} 버전이 나왔습니다.`;

const dataDir = mkdtempSync(join(tmpdir(), 'moa-f18ui-data-'));
const apkDir = mkdtempSync(join(tmpdir(), 'moa-f18ui-apk-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-f18ui-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-f18ui-results-'));
const downloads = join(output, 'downloads');
mkdirSync(downloads);
const report = { spec: '계약 F18(main 877ff05)', base: BASE, root: ROOT, checks: [], console: [], external: [], notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 10000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { try { const v = await action(); if (v) return v; } catch { /* 재시도 */ } await pause(100); }
  throw new Error(message);
}
async function portOpen() { try { await fetch(`${BASE}/api/auth/status`); return true; } catch { return false; } }

// ---- 지어낸 APK와 latest.json(원장 절차처럼 임시 파일 → 교체) ----
const apkBytes = {};
function release(version, code) {
  const data = Buffer.concat([Buffer.from(`FAKE-APK-${version}-`), randomBytes(5000)]);
  const file = `maemae-moa-${version}-debug.apk`;
  writeFileSync(join(apkDir, file), data);
  apkBytes[version] = data;
  const meta = { version_name: version, version_code: code, file, sha256: createHash('sha256').update(data).digest('hex'), size: data.length,
    published_at: '2026-11-30T12:00:00Z' };
  writeFileSync(join(apkDir, 'latest.json.tmp'), JSON.stringify(meta));
  renameSync(join(apkDir, 'latest.json.tmp'), join(apkDir, 'latest.json'));
  return meta;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.next = 0; this.pending = new Map(); this.listeners = new Map();
    ws.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
      else for (const cb of this.listeners.get(m.method) || []) cb(m.params);
    });
  }
  on(method, cb) { this.listeners.set(method, [...(this.listeners.get(method) || []), cb]); }
  send(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error(`CDP 시간 초과: ${method}`)); }, 15000);
      this.pending.set(id, { resolve: ok, reject: fail, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`페이지 평가 실패: ${r.exceptionDetails.exception?.description?.slice(0, 200) || r.exceptionDetails.text}`);
    return r.result.value;
  }
  call(fn, arg) { return this.eval(`(${fn.toString()})(${JSON.stringify(arg ?? null)})`); }
}
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  return new CDP(ws);
}

let server, edge, cdp, browser, serverExited = false, edgeExited = false;
let block = null;                   // 이 경로 요청을 실패시킨다(조회 실패 시험)
let expectedFailures = 0;           // 막은 요청 때문에 나는 콘솔 오류 수(조회 실패 시험)
const apkRequests = [];
async function check(name, fn) {
  try { await fn(); report.checks.push({ name, result: '통과' }); }
  catch (e) {
    report.checks.push({ name, result: '실패', reason: e.message });
    try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `fail-${report.checks.length}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ }
  }
}
async function snap(name) { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); }
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`), '화면 전환이 끝나지 않음', 8000).catch(() => {});
  await pause(200);
}
async function as(userAgent, width = 390) {
  await cdp.send('Emulation.setUserAgentOverride', { userAgent, platform: 'Linux armv8l' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 360 ? 740 : 844, deviceScaleFactor: 2, mobile: true });
}
let clockMinutes = 0, clockScript = null;
async function advanceClock() {
  // 새 문서의 Date를 앞당긴다(조회 결과 5분 재사용이 다음 시험에 섞이지 않게).
  clockMinutes += 6;
  if (clockScript) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: clockScript });
  ({ identifier: clockScript } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
    `(()=>{const off=${clockMinutes * 60000};const R=Date;class S extends R{constructor(...a){a.length?super(...a):super(R.now()+off);}static now(){return R.now()+off;}}window.Date=S;})();` }));
}
async function openHome(hash = '#/home') {
  await advanceClock();
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?ts=${Date.now()}${hash}` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), `${hash} 로드 실패`);
  await until(() => cdp.eval(`!!document.querySelector('main') && [...document.querySelectorAll('h1,h2,h3')].some(h=>h.getBoundingClientRect().width>0)`), '홈 내용이 나오지 않음');
  await pause(1500);                // 업데이트 조회가 끝날 시간(계약: 오프라인·조회 실패면 띠 없음)
  await settle();
}

// ---- 페이지 안 함수(공개 DOM·글자만) ----
function updateState(text) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  const flat = (document.body.innerText || '').replace(/\s+/g, ' ');
  const holder = text ? [...document.querySelectorAll('body *')].find((e) => vis(e) && own(e).includes(text)) : null;
  let box = holder;
  while (box && box.parentElement && !([...box.querySelectorAll('a,button')].some((b) => vis(b) && b.textContent.trim() === '받기')
    && [...box.querySelectorAll('a,button')].some((b) => vis(b) && b.textContent.trim() === '나중에'))) box = box.parentElement;
  const controls = box ? [...box.querySelectorAll('a,button')].filter(vis).map((b) => ({ text: b.textContent.trim(), tag: b.tagName.toLowerCase(),
    href: b.tagName === 'A' ? b.href : null, download: b.hasAttribute('download') })) : [];
  const apkLinks = [...document.querySelectorAll('a')].filter(vis).filter((a) => /\/api\/app\/android\/apk/.test(a.href)).map((a) => a.textContent.trim());
  const anyNewApp = /새 앱 \S+ 버전이 나왔습니다/.test(flat);
  const guide = arguments[1] || '';
  return { bannerVisible: !!holder, anyNewApp, controls, apkLinks, flat: flat.slice(0, 400), overflowX: document.documentElement.scrollWidth - innerWidth,
    guideAnywhere: flat.includes(guide), guideInBanner: !!(box && (box.innerText || '').replace(/\s+/g, ' ').includes(guide)) };
}
const stateOf = (text) => cdp.eval(`(${updateState.toString()})(${JSON.stringify(text)}, ${JSON.stringify(GUIDE)})`);
// 설정은 #/settings 주소로 연다. 앱(MaemaeMoaAndroid/1) 안에서는 웹 머리글(톱니)을 숨기고 네이티브 메뉴가 이 주소를 연다
// (android MainActivity의 '웹 앱 설정' → openInternal("#/settings")). 1회차는 톱니를 눌러 앱 사용자 에이전트에서 오판했다.
async function openSettings() {
  await openHome('#/settings');
  await until(() => cdp.eval(`/테마/.test(document.body.innerText)`), '설정 화면이 열리지 않음');
  await pause(800);
  await settle();
  return cdp.eval(`(document.body.innerText||'').replace(/\\s+/g,' ')`);
}
const clickText = (text, scopeText) => cdp.eval(`(()=>{const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0};
  const own=e=>[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim();
  let root=document.body; if(${JSON.stringify(scopeText)}){const h=[...document.querySelectorAll('body *')].find(e=>vis(e)&&own(e).includes(${JSON.stringify(scopeText)}));
    root=h; while(root&&root.parentElement&&![...root.querySelectorAll('a,button')].some(b=>vis(b)&&b.textContent.trim()===${JSON.stringify(text)})) root=root.parentElement;}
  const b=root&&[...root.querySelectorAll('a,button')].find(b=>vis(b)&&b.textContent.trim()===${JSON.stringify(text)}); if(!b) throw new Error(${JSON.stringify(text)}+' 없음'); b.click(); return true})()`);

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  release('0.12.0', 5);
  const env = { ...process.env, MOA_DATA_DIR: dataDir, MOA_APK_DIR: apkDir, MOA_OCR: 'off', PYTHONDONTWRITEBYTECODE: '1' };   // 후보 트리에 __pycache__를 남기지 않음
  for (const name of Object.keys(env)) if (name.startsWith('MOA_GITHUB')) delete env[name];
  server = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORT)], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
  server.on('exit', () => { serverExited = true; });
  await until(portOpen, '시험 서버 시작 실패', 30000);

  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--lang=ko-KR', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  edge.on('exit', () => { edgeExited = true; });
  const cdpPort = await until(() => { const f = join(profile, 'DevToolsActivePort'); return existsSync(f) && Number(readFileSync(f, 'utf8').split('\n')[0]); }, 'Edge CDP 포트 없음', 15000);
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  cdp = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  browser = await connect((await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json()).webSocketDebuggerUrl);
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  const done = new Map();
  browser.on('Browser.downloadProgress', (p) => { if (p.state === 'completed') done.set(p.guid, true); });
  for (const d of ['Page', 'Runtime', 'Log', 'Network', 'Debugger']) await cdp.send(`${d}.enable`);
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== BASE) { report.external.push(url.origin); cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); return; }
    if (url.pathname === '/api/app/android/apk') apkRequests.push(request.url);
    if (block && url.pathname === block) { cdp.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }).catch(() => {}); return; }
    cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  cdp.on('Runtime.exceptionThrown', (p) => report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => ['error', 'assert'].includes(p.type) && report.console.push(`console.${p.type}: ${String(p.args?.[0]?.value ?? '').slice(0, 160)}`));
  report.foreign_console = [];
  cdp.on('Log.entryAdded', async ({ entry }) => {
    if (entry.level !== 'error') return;
    if (/icon from the Manifest/i.test(entry.text)) return;
    if (expectedFailures > 0 && /\/api\/app\/android/.test(`${entry.text} ${entry.url || ''}`)) { expectedFailures--; report.notes.push('막은 조회의 콘솔 오류(예상)'); return; }
    const frame = entry.stackTrace?.callFrames?.[0];
    const url = entry.url || frame?.url || '';
    // 앱 출처의 파일이 아닌 스크립트(브라우저가 넣은 스크립트 등, URL 없음)의 오류는 앱 오류로 세지 않고, 출처를 가리게 원문 앞부분을 남긴다
    // (check_calendar_swipe.mjs와 같은 처리). 2회차에 CSP unsafe-eval 기록 21건이 이렇게 나왔다.
    if (!url.startsWith(BASE)) {
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.slice(0, 160)).catch(() => '');
      const key = `${entry.source}|${frame?.scriptId}|${frame?.lineNumber}`;
      const seen = report.foreign_console.find((x) => x.key === key);
      if (seen) seen.count++; else report.foreign_console.push({ key, text: entry.text.slice(0, 120), url, line: frame?.lineNumber, source_head: head, count: 1 });
      return;
    }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 160)} ${url}`);
  });

  await as(UA.browser);
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  const setup = await cdp.eval(`fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'f18ui-${randomBytes(3).toString('hex')}',password:'${randomBytes(12).toString('hex')}'})}).then(r=>r.status)`);
  assert.equal(setup, 200, '합성 계정 실패');

  const noBanner = async (label) => {
    const s = await stateOf(null);
    assert(!s.anyNewApp, `${label}: 알림 띠가 보임 — ${s.flat.slice(0, 160)}`);
    assert.deepEqual(s.apkLinks, [], `${label}: 받기 링크가 보임`);
  };

  await check('일반 브라우저: 알림 띠·받기 없음, 설정에 앱 버전 줄 없음', async () => {
    await as(UA.browser); await openHome(); await noBanner('일반 브라우저');
    const text = await openSettings();
    assert(!/앱 버전/.test(text), '앱 밖 브라우저에 앱 버전 줄');
    assert(!/최신 \S+ · 받기/.test(text), '앱 밖 브라우저에 최신·받기');
  });
  await check('앱 버전 토큰 없는 예전 앱(MaemaeMoaAndroid/1만): 알림 띠·받기·설정 줄 모두 없음', async () => {
    await as(UA.oldApp); await openHome(); await noBanner('예전 앱');
    const text = await openSettings();
    assert(!/앱 버전/.test(text), '해석 확정: 토큰이 없으면 설정 줄도 없음');
    assert(!/최신 \S+ · 받기/.test(text), '예전 앱 설정에 받기');
  });
  for (const [label, version] of [['형식 다른 판(0.11)', '0.11'], ['형식 다른 판(0.11.0-beta)', '0.11.0-beta'], ['형식 다른 판(０.11.0)', '０.11.0']]) {
    await check(`앱 ${label}: 알림 띠·설정 줄 모두 없음`, async () => {
      await as(UA.app(version)); await openHome(); await noBanner(label);
      const text = await openSettings();
      assert(!/앱 버전/.test(text), `해석 확정: 앱 판 형식이 깨졌으면 설정 줄도 없음 — ${label}`);
    });
  }
  for (const [label, version] of [['같은 판(0.12.0)', '0.12.0'], ['더 높은 판(0.13.0)', '0.13.0']]) {
    await check(`앱 ${label}: 알림 띠 없음, 설정은 앱 버전 줄만(최신·받기 없음)`, async () => {
      await as(UA.app(version)); await openHome(); await noBanner(label);
      const text = await openSettings();
      assert(new RegExp(`앱 버전 ${version.replace(/\./g, '\\.')}`).test(text), `설정에 '앱 버전 ${version}' 없음`);
      assert(!/최신 \S+ · 받기/.test(text), '새 판이 없는데 최신·받기');
    });
  }
  await check('MaemaeMoaApp/ 토큰만 있는 사용자 에이전트(MaemaeMoaAndroid/1 없음)도 앱으로 본다: 띠가 보인다', async () => {
    await as(UA.tokenOnly('0.11.0')); await openHome();
    await until(async () => (await stateOf(banner('0.12.0'))).bannerVisible, '해석 확정: 앱 판별은 MaemaeMoaApp/ 토큰만 — 띠가 보이지 않음');
  });
  await check('조회 실패(업데이트 조회를 끊음): 띠 없음, 홈은 그대로(띠 없는 정상 홈과 같은 글자)', async () => {
    // 기준: 같은 판 앱(띠가 없는 정상 조회)의 홈 글자. 1회차는 다른 절(288행)의 빈 화면 문구를 그대로 찾아 오판했다.
    const mainText = () => cdp.eval(`(([...document.querySelectorAll('main')].find(m=>m.getBoundingClientRect().width>0)||document.body).innerText||'').replace(/\\s+/g,' ').trim()`);
    await as(UA.app('0.12.0')); await openHome();
    const normal = await mainText();
    block = '/api/app/android'; expectedFailures = 2;
    const consoleBefore = report.console.length;
    let blocked;
    try { await as(UA.app('0.11.0')); await openHome(); await noBanner('조회 실패'); blocked = await mainText(); }
    finally {
      block = null; expectedFailures = 0;
      // 일부러 끊은 조회 동안의 콘솔은 실패로 세지 않고 참고로만 남긴다(계약은 그때 화면이 그대로인지만 정한다).
      report.notes.push(...report.console.splice(consoleBefore).map((m) => `조회 실패 중 콘솔(참고): ${m}`));
    }
    assert(normal.length > 0, '시험 전제: 정상 홈 글자');
    assert.equal(blocked, normal, '조회가 실패해도 홈 화면은 정상 때와 같아야 한다');
  });

  for (const width of [390, 360]) {
    await check(`앱 0.11.0, ${width}px: 띠 '${banner('0.12.0')}' + 받기(같은 출처 APK 링크) + 나중에, 가로 넘침 없음`, async () => {
      await as(UA.app('0.11.0'), width); await openHome();
      const s = await until(async () => { const v = await stateOf(banner('0.12.0')); return v.bannerVisible ? v : null; }, '알림 띠가 보이지 않음');
      const get = s.controls.find((c) => c.text === '받기');
      assert(get, `받기 없음 ${JSON.stringify(s.controls)}`);
      assert(s.controls.some((c) => c.text === '나중에'), '나중에 없음');
      assert.equal(get.href, `${BASE}/api/app/android/apk`, '받기는 같은 출처 /api/app/android/apk 링크');
      assert(s.overflowX <= 0, `가로 넘침 ${s.overflowX}px`);
      await snap(`banner-${width}`);
    });
  }
  await check('받기: 같은 출처에서 그 APK 바이트를 내려받고, 누른 뒤에 띠 안에 설치 안내 문장을 보인다', async () => {
    await as(UA.app('0.11.0')); await openHome();
    const first = await until(async () => { const v = await stateOf(banner('0.12.0')); return v.bannerVisible ? v : null; }, '알림 띠가 보이지 않음');
    assert(!first.guideAnywhere, '해석 확정: 설치 안내는 받기를 누른 뒤에 보인다(누르기 전에 보임)');
    const before = apkRequests.length;
    await clickText('받기', banner('0.12.0'));
    await until(() => apkRequests.length > before, '받기를 눌러도 APK 요청이 없음');
    const file = await until(() => readdirSync(downloads).find((n) => n.endsWith('.apk') && !n.endsWith('.crdownload')), '내려받은 APK 파일이 없음', 15000);
    report.notes.push(`내려받은 파일 이름: ${file}`);
    assert.equal(file, 'maemae-moa-0.12.0-debug.apk', 'Content-Disposition의 파일 이름');
    assert(readFileSync(join(downloads, file)).equals(apkBytes['0.12.0']), '내려받은 바이트가 서버의 APK와 다름');
    const after = await until(async () => { const v = await stateOf(banner('0.12.0')); return v.guideInBanner ? v : null; }, '받기를 누른 뒤 띠 안에 설치 안내 문장이 없음');
    assert(after.bannerVisible);
    await snap('after-download');
  });
  await check('나중에: 띠가 닫히고, 같은 판으로는 다시 열어도 띠가 없다', async () => {
    await as(UA.app('0.11.0')); await openHome();
    await until(async () => (await stateOf(banner('0.12.0'))).bannerVisible, '알림 띠가 보이지 않음');
    await clickText('나중에', banner('0.12.0'));
    await until(async () => !(await stateOf(banner('0.12.0'))).bannerVisible, '나중에를 눌러도 띠가 남음');
    await openHome(); await noBanner('나중에 뒤 같은 판');
  });
  await check("설정: '앱 버전 0.11.0'과 '최신 0.12.0 · 받기'(나중에와 무관하게 늘)", async () => {
    await as(UA.app('0.11.0')); await openHome();
    const text = await openSettings();
    assert(/앱 버전 0\.11\.0/.test(text), `앱 버전 줄 없음: ${text.slice(0, 200)}`);
    assert(/최신 0\.12\.0 · 받기/.test(text), '최신·받기 없음(나중에와 무관하게 보여야 함)');
    const links = await cdp.eval(`[...document.querySelectorAll('a')].filter(a=>a.getBoundingClientRect().width>0&&a.textContent.trim()==='받기').map(a=>a.href)`);
    assert(links.includes(`${BASE}/api/app/android/apk`), `설정의 받기 링크 ${JSON.stringify(links)}`);
    await snap('settings');
  });
  await check('더 높은 판(0.12.1)으로 교체하면(서버 재시작 없음) 띠가 다시 뜬다', async () => {
    release('0.12.1', 6);
    await as(UA.app('0.11.0')); await openHome();
    await until(async () => (await stateOf(banner('0.12.1'))).bannerVisible, '더 높은 판의 띠가 보이지 않음');
  });
  await check('브라우저 저장소가 실패해도 동작: 띠가 보이고 나중에가 닫힌다(예외 없음)', async () => {
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
      `(()=>{const bad=()=>{throw new DOMException('시험: 저장소 막힘','SecurityError')};
        try{for(const k of ['getItem','setItem','removeItem'])Storage.prototype[k]=bad;}catch(e){}
        try{Object.defineProperty(window,'localStorage',{get:bad,configurable:true});}catch(e){}})();` });
    const errorsBefore = report.console.length;
    try {
      release('0.12.2', 7);
      await as(UA.app('0.11.0')); await openHome();
      await until(async () => (await stateOf(banner('0.12.2'))).bannerVisible, '저장소가 막힌 때 띠가 보이지 않음');
      await clickText('나중에', banner('0.12.2'));
      await until(async () => !(await stateOf(banner('0.12.2'))).bannerVisible, '저장소가 막힌 때 나중에가 띠를 닫지 못함');
    } finally { await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
    assert.deepEqual(report.console.slice(errorsBefore), [], '저장소가 막힌 때 콘솔 오류·예외');
  });
  await check('이 서버 밖 요청 0', async () => { assert.deepEqual(report.external, []); });
  await check('콘솔 오류·예외 0(막은 조회 제외)', async () => { assert.deepEqual(report.console, []); });
} catch (e) {
  report.checks.push({ name: '준비', result: '실패', reason: e.message });
} finally {
  if (browser) browser.ws.close();
  if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.ws.close(); }
  for (let i = 0; i < 30 && edge && !edgeExited; i++) await pause(100);
  if (edge && !edgeExited) edge.kill();
  if (server && !serverExited) server.kill();
  for (let i = 0; i < 50 && server && !serverExited; i++) await pause(100);
  for (let i = 0; i < 30 && (await portOpen()); i++) await pause(200);
  report.server_stopped = !(await portOpen());
  for (const dir of [profile, dataDir, apkDir, downloads]) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.notes.push(`정리 필요: ${dir}`); } }
  const failed = report.checks.filter((c) => c.result !== '통과').length;
  report.summary = `${report.checks.length - failed}개 통과, ${failed}개 실패`;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
