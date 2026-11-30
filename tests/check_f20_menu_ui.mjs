// F20 웹 '+' 메뉴의 앱 판 조건 UI 점검(Claude 검증, 준비만 — 총괄 UI 슬롯에서 돈다).
// 기준: 계약 F20(main a22e41d) '들어가는 곳'(859행)과 '구현 확정'의 웹 '+' 메뉴 줄(910행), F18 '대상과 앱 버전'·'해석 확정'(앱 판별).
//   910 "MaemaeMoaApp/ 판이 0.14.0 이상이면 '캡처 분류하기'(→ maemaemoa://classify), 0.11.0 이상 0.14.0 미만이면 같은 자리에
//        '새 앱(0.14.0 이상)이 필요합니다'와 F18 받기(서버 최신 APK 판이 0.14.0 이상일 때만 받기 단추. 그보다 낮으면 안내만).
//        F18 띠의 '나중에'와 무관하게 이 받기는 남는다. 앱 판 형식이 깨진 토큰은 메뉴 항목 없음, 토큰 없는 예전 앱·일반 브라우저는 메뉴 항목 없음."
//   859 "웹 '+' 메뉴의 '캡처 올리기' 바로 아래" / "서버에 새 경로를 만들지 않는다".
// 구현 내부(클래스·변수·저장소 키)를 보지 않고 공개 DOM·글자·링크 주소·내비게이션 요청만 본다. 사용자 에이전트는 CDP로 흉내 낸다.
// 실행: $env:MOA_TEST_ROOT='<후보>'; $env:MOA_TEST_PYTHON='<python>'; node tests/check_f20_menu_ui.mjs
//   임시 MOA_DATA_DIR·MOA_APK_DIR(지어낸 APK 바이트와 latest.json, F18 형식)로 127.0.0.1:8776(MOA_F20_UI_PORT, 8771~8779) 서버와
//   헤드리스 Edge를 스스로 띄우고 끝나면 지운다(서버는 PYTHONDONTWRITEBYTECODE=1). 결과는 TEMP moa-f20menu-results-*.
// 데스크톱 Edge는 maemaemoa:// 처리기가 없어 "Failed to launch 'maemaemoa://classify'…" 기록을 남길 수 있다. 앱 WebView는 이 주소를
//   가로채므로(계약) 이 한 가지 기록만 '예상된 것'으로 따로 센다.
// 확인하지 않는 것: 실제 앱 WebView가 이 주소를 가로채 네이티브 분류 화면을 여는 것(APK 점검·실기기), 앱 오른쪽 위 메뉴.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const PORT = Number(process.env.MOA_F20_UI_PORT || 8776);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python), 'Python(MOA_TEST_PYTHON)이 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

const CLASSIFY = '캡처 분류하기';
const CLASSIFY_URL = 'maemaemoa://classify';
const NOTICE = '새 앱(0.14.0 이상)이 필요합니다';
const UPLOAD = '캡처 올리기';
const WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; SM-S921N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36';
const UA = {
  app: (v) => `${WEBVIEW} MaemaeMoaAndroid/1 MaemaeMoaApp/${v}`,
  tokenOnly: (v) => `${WEBVIEW} MaemaeMoaApp/${v}`,                    // F18 해석 확정: 앱 판별은 MaemaeMoaApp/ 토큰만
  oldApp: `${WEBVIEW} MaemaeMoaAndroid/1`,                             // 토큰 없는 예전 앱(0.9.0 이하)
  browser: WEBVIEW.replace('; wv', '').replace(' Version/4.0', ''),   // 일반 모바일 브라우저
};

const dataDir = mkdtempSync(join(tmpdir(), 'moa-f20menu-data-'));
const apkDir = mkdtempSync(join(tmpdir(), 'moa-f20menu-apk-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-f20menu-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-f20menu-results-'));
const report = { spec: '계약 F20 910행(main a22e41d) 웹 + 메뉴 + F18 판 규칙', base: BASE, root: ROOT, checks: [], console: [], expected_launch: [],
  foreign_console: [], external: [], navigations: [], notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 10000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { try { const v = await action(); if (v) return v; } catch { /* 재시도 */ } await pause(100); }
  throw new Error(message);
}
async function portOpen() { try { await fetch(`${BASE}/api/auth/status`); return true; } catch { return false; } }

// ---- 지어낸 APK와 latest.json(F18 형식, 임시 파일 → 교체) ----
let current = null;
function release(version, code) {
  const data = Buffer.concat([Buffer.from(`FAKE-APK-${version}-`), randomBytes(4000)]);
  const file = `maemae-moa-${version}-debug.apk`;
  writeFileSync(join(apkDir, file), data);
  const meta = { version_name: version, version_code: code, file, sha256: createHash('sha256').update(data).digest('hex'), size: data.length,
    published_at: '2026-11-30T12:00:00Z' };
  writeFileSync(join(apkDir, 'latest.json.tmp'), JSON.stringify(meta));
  renameSync(join(apkDir, 'latest.json.tmp'), join(apkDir, 'latest.json'));
  current = meta;
  return meta;
}
function withdraw() {   // latest.json을 치워 '없음'(available:false)으로
  if (existsSync(join(apkDir, 'latest.json'))) renameSync(join(apkDir, 'latest.json'), join(apkDir, `gone-${Date.now()}.json`));
  current = null;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.next = 0; this.pending = new Map(); this.listeners = new Map();
    ws.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(`CDP 오류: ${m.error.message}`)) : p.resolve(m.result); }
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

let server, edge, cdp, serverExited = false, edgeExited = false;
async function check(name, fn) {
  try { await fn(); report.checks.push({ name, result: '통과' }); }
  catch (e) {
    report.checks.push({ name, result: '실패', reason: e.message });
    try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `fail-${report.checks.length}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ }
  }
}
async function snap(name) { try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ } }
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`), '화면 전환이 끝나지 않음', 8000).catch(() => {});
  await pause(200);
}
async function as(userAgent, width = 390) {
  await cdp.send('Emulation.setUserAgentOverride', { userAgent, platform: 'Linux armv8l' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 360 ? 740 : 844, deviceScaleFactor: 2, mobile: true });
}
// F18 조회 결과 5분 재사용이 다음 시나리오에 섞이지 않게 새 문서마다 페이지 시계를 6분씩 당긴다(check_f18_update_ui.mjs와 같음).
let clockMinutes = 0, clockScript = null;
async function advanceClock() {
  clockMinutes += 6;
  if (clockScript) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: clockScript });
  ({ identifier: clockScript } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
    `(()=>{const off=${clockMinutes * 60000};const R=Date;class S extends R{constructor(...a){a.length?super(...a):super(R.now()+off);}static now(){return R.now()+off;}}window.Date=S;})();` }));
}
async function openHome() {
  await advanceClock();
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?ts=${Date.now()}#/home` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), '홈 로드 실패');
  await until(() => cdp.eval(`[...document.querySelectorAll('main')].some(m=>m.getBoundingClientRect().width>0)`), '홈 내용이 나오지 않음');
  await pause(1500);          // F18 조회가 끝날 시간
  await settle();
}

// ---- 페이지 안 함수(공개 DOM만) ----
// '+' 단추: 화면 아래쪽(하단 탭 줄)에서 탭 이름(홈·달력·캡처·종목)이 아닌 누를 수 있는 것.
function plusButton() {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const txt = (e) => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim();
  const tabs = ['홈', '달력', '캡처', '종목'];
  const c = [...document.querySelectorAll('button,a,[role=button]')].filter(vis).filter((e) => e.getBoundingClientRect().top > innerHeight * 0.75)
    .filter((e) => !tabs.includes(txt(e)));
  const plus = c.find((e) => /^\+$|추가|기록|올리기|만들기|메뉴/.test(txt(e))) || c[0];
  if (!plus) return null;
  const r = plus.getBoundingClientRect();
  return { name: txt(plus), x: r.x + r.width / 2, y: r.y + r.height / 2 };
}
// 열린 메뉴: '캡처 올리기' 항목을 품은 메뉴 영역에서 항목·안내·받기를 읽는다.
function menuState(args) {
  const { UPLOAD, CLASSIFY, NOTICE } = args;
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const txt = (e) => (e.textContent || '').replace(/\s+/g, ' ').trim();
  const clickable = 'a,button,[role=menuitem],[role=button],[role=link]';
  // '캡처 올리기'는 홈의 빈 상태 단추로도 있다(0.14.0 실행에서 확인: 시트 뒤 홈 단추를 먼저 잡았다). 열린 대화 상자·시트 안의 것을 먼저,
  // 없으면 화면에서 가장 아래(시트는 아래에서 올라온다)의 것을 쓴다.
  const uploads = [...document.querySelectorAll(clickable)].filter(vis).filter((e) => txt(e).startsWith(UPLOAD) || (e.getAttribute('aria-label') || '').startsWith(UPLOAD));
  const upload = uploads.find((e) => e.closest('[role=dialog],dialog[open],[aria-modal="true"]'))
    || uploads.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0];
  if (!upload) return { open: false };
  let box = upload.closest('[role=dialog],[role=menu],dialog') || upload.parentElement;
  while (box && box.parentElement && [...box.querySelectorAll(clickable)].filter(vis).length < 2) box = box.parentElement;
  const items = [...box.querySelectorAll(clickable)].filter(vis).filter((e) => !e.parentElement.closest(clickable));
  const noticeEl = [...box.querySelectorAll('*')].filter(vis).find((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.includes(NOTICE)))
    || null;
  const flat = (box.innerText || '').replace(/\s+/g, ' ');
  // 문서 순서로 항목과 안내를 늘어놓고 '캡처 올리기' 다음 것이 무엇인지 본다.
  const blocks = [...items.map((e) => ({ e, kind: txt(e).startsWith(CLASSIFY) ? 'classify' : txt(e) === '받기' ? 'download' : 'item', text: txt(e).slice(0, 40) }))];
  if (noticeEl) blocks.push({ e: noticeEl, kind: 'notice', text: NOTICE });
  blocks.sort((a, b) => (a.e === b.e ? 0 : a.e.compareDocumentPosition(b.e) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const at = blocks.findIndex((b) => b.e === upload || b.e.contains(upload));
  const after = blocks[at + 1] || null;
  const classify = items.find((e) => txt(e).startsWith(CLASSIFY) || (e.getAttribute('aria-label') || '').startsWith(CLASSIFY));
  const download = items.find((e) => txt(e) === '받기');
  const top = (e) => (e ? e.getBoundingClientRect().top : null);
  return {
    open: true, items: items.map((e) => txt(e).slice(0, 40)), after: after ? after.kind : null, afterText: after ? after.text : null,
    classify: classify ? { tag: classify.tagName.toLowerCase(), href: classify.getAttribute('href'), name: classify.getAttribute('aria-label') || txt(classify),
      below: top(classify) > top(upload) } : null,
    notice: !!noticeEl || flat.includes(NOTICE), noticeBelow: noticeEl ? top(noticeEl) > top(upload) : null,
    download: download ? { tag: download.tagName.toLowerCase(), href: download.tagName === 'A' ? download.href : null } : null,
    anyClassifyText: (document.body.innerText || '').includes(CLASSIFY), anyNoticeText: (document.body.innerText || '').includes(NOTICE),
    overflowX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
  };
}
async function openMenu() {
  const p = await until(() => cdp.call(plusButton), "'+' 단추를 찾지 못함");
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: p.x, y: p.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: p.x, y: p.y });
  await settle();
  const s = await until(async () => { const v = await cdp.call(menuState, { UPLOAD, CLASSIFY, NOTICE }); return v.open ? v : null; }, `'+'(${p.name})를 눌러도 '${UPLOAD}'가 있는 메뉴가 열리지 않음`);
  await pause(300);
  return cdp.call(menuState, { UPLOAD, CLASSIFY, NOTICE });
}
async function scenario(userAgent, width = 390) { await as(userAgent, width); await openHome(); return openMenu(); }
function expectNone(s, label) {
  assert.equal(s.classify, null, `${label}: '${CLASSIFY}' 항목이 보임`);
  assert(!s.notice, `${label}: '${NOTICE}' 안내가 보임`);
  assert(!s.anyClassifyText && !s.anyNoticeText, `${label}: 화면 어딘가에 분류하기·새 앱 안내 글자가 있음`);
}
function expectClassify(s, label) {
  assert(s.classify, `${label}: '${CLASSIFY}' 항목이 없음 ${JSON.stringify(s.items)}`);
  assert.equal(s.after, 'classify', `${label}: '${UPLOAD}' 바로 다음이 '${CLASSIFY}'가 아님(다음: ${s.afterText})`);
  assert(s.classify.below, `${label}: '${CLASSIFY}'가 '${UPLOAD}' 아래에 있지 않음`);
  assert(!s.notice, `${label}: 0.14.0 이상인데 '${NOTICE}'가 보임`);
  assert.equal(s.download, null, `${label}: 0.14.0 이상인데 메뉴에 받기가 있음`);
}
function expectNotice(s, label, withDownload) {
  assert.equal(s.classify, null, `${label}: 0.14.0 미만인데 '${CLASSIFY}' 항목이 보임`);
  assert(s.notice, `${label}: '${NOTICE}' 안내가 없음 ${JSON.stringify(s.items)}`);
  assert.equal(s.after, 'notice', `${label}: '${UPLOAD}' 바로 다음 자리에 안내가 없음(다음: ${s.afterText})`);
  assert(s.noticeBelow, `${label}: 안내가 '${UPLOAD}' 아래에 있지 않음`);
  if (withDownload) {
    assert(s.download, `${label}: 서버 최신 APK(${current?.version_name})가 0.14.0 이상인데 받기가 없음`);
    assert.equal(s.download.href, `${BASE}/api/app/android/apk`, `${label}: 받기가 같은 출처 /api/app/android/apk가 아님`);
  } else assert.equal(s.download, null, `${label}: 서버 최신 APK가 없거나 0.14.0 미만(${current?.version_name ?? '없음'})인데 받기가 있음`);
}

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  release('0.14.0', 5);
  const env = { ...process.env, MOA_DATA_DIR: dataDir, MOA_APK_DIR: apkDir, MOA_OCR: 'off', PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of Object.keys(env)) if (name.startsWith('MOA_GITHUB')) delete env[name];
  server = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORT)], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
  server.on('exit', () => { serverExited = true; });
  await until(portOpen, '시험 서버 시작 실패', 30000);
  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--lang=ko-KR', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  edge.on('exit', () => { edgeExited = true; });
  const cdpPort = await until(() => { const f = join(profile, 'DevToolsActivePort'); return existsSync(f) && Number(readFileSync(f, 'utf8').split('\n')[0]); }, 'Edge CDP 포트 없음', 15000);
  const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  cdp = new CDP(ws);
  for (const d of ['Page', 'Runtime', 'Log', 'Network', 'Debugger']) await cdp.send(`${d}.enable`);
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  cdp.on('Page.javascriptDialogOpening', ({ type, message }) => { report.notes.push(`브라우저 대화 상자(${type}): ${message.slice(0, 60)}`); cdp.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    if (!request.url.startsWith(BASE) && !/^(data|blob):/.test(request.url)) {
      report.external.push(request.url.slice(0, 120)); cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); return;
    }
    cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  // 내비게이션 요청(앱 전용 주소)과 서버 요청(새 경로 없음)을 남긴다.
  for (const ev of ['Page.frameRequestedNavigation', 'Page.frameStartedNavigating', 'Page.frameScheduledNavigation']) cdp.on(ev, (p) => p?.url && report.navigations.push({ ev, url: p.url.slice(0, 120) }));
  const serverPaths = [];
  cdp.on('Network.requestWillBeSent', ({ request }) => { if (request.url.startsWith(BASE)) serverPaths.push(new URL(request.url).pathname); });
  const launchNote = (text) => text.includes(CLASSIFY_URL) && /Failed to launch|scheme does not have a registered handler/i.test(text);
  cdp.on('Runtime.exceptionThrown', (p) => report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (!['error', 'assert'].includes(p.type)) return;
    const text = String(p.args?.[0]?.value ?? '');
    if (launchNote(text)) report.expected_launch.push(text.slice(0, 160)); else report.console.push(`console.${p.type}: ${text.slice(0, 160)}`);
  });
  cdp.on('Log.entryAdded', async ({ entry }) => {
    if (entry.level !== 'error' || /icon from the Manifest/i.test(entry.text)) return;
    if (launchNote(entry.text)) { report.expected_launch.push(entry.text.slice(0, 160)); return; }
    const frame = entry.stackTrace?.callFrames?.[0];
    const url = entry.url || frame?.url || '';
    if (!url.startsWith(BASE)) {        // 앱 출처 밖 스크립트의 기록은 따로(check_f18_update_ui.mjs와 같음)
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.slice(0, 160)).catch(() => '');
      report.foreign_console.push({ text: entry.text.slice(0, 120), url, source_head: head });
      return;
    }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 160)} ${url}`);
  });

  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  const tag = randomBytes(2).toString('hex');
  assert.equal(await cdp.eval(`fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'f20menu-${tag}',password:'${randomBytes(12).toString('hex')}'})}).then(r=>r.status)`), 200, '합성 계정 실패');

  // ---- 메뉴 항목 없음 ----
  for (const [label, ua] of [['일반 브라우저', UA.browser], ['토큰 없는 예전 앱(MaemaeMoaAndroid/1만)', UA.oldApp]]) {
    await check(`${label}: '+' 메뉴에 '${UPLOAD}'만, 분류하기·새 앱 안내 없음`, async () => { expectNone(await scenario(ua), label); });
  }
  for (const v of ['0.14', '0.14.0-beta', '０.14.0']) {
    await check(`판 형식이 깨진 앱 토큰(${v}): 분류하기·새 앱 안내 없음(910행)`, async () => { expectNone(await scenario(UA.app(v)), `앱 ${v}`); });
  }

  // ---- 0.14.0 이상: 캡처 분류하기 ----
  for (const v of ['0.14.0', '0.14.1', '0.14.10', '0.15.0', '1.0.0']) {
    await check(`앱 ${v}: '${UPLOAD}' 바로 아래 '${CLASSIFY}', 새 앱 안내·받기 없음`, async () => {
      const s = await scenario(UA.app(v));
      report.notes.push(`앱 ${v} 메뉴: ${JSON.stringify(s.items)} / 분류하기 ${JSON.stringify(s.classify)}`);
      expectClassify(s, `앱 ${v}`);
    });
  }
  await check(`MaemaeMoaApp/ 토큰만(MaemaeMoaAndroid/1 없음) 0.14.0도 앱: '${CLASSIFY}'`, async () => { expectClassify(await scenario(UA.tokenOnly('0.14.0')), '토큰만 0.14.0'); });
  await check(`앱 0.14.0: '${CLASSIFY}'를 누르면 ${CLASSIFY_URL}로 이동을 요청하고 서버에는 새 경로 요청이 없음, 화면은 그대로`, async () => {
    const s = await scenario(UA.app('0.14.0'));
    assert(s.classify, `'${CLASSIFY}' 없음`);
    if (s.classify.tag === 'a') assert.equal(s.classify.href, CLASSIFY_URL, `링크 주소가 ${CLASSIFY_URL}가 아님: ${s.classify.href}`);
    const navMark = report.navigations.length, launchMark = report.expected_launch.length, pathMark = serverPaths.length;
    const before = await cdp.eval('location.href');
    await cdp.eval(`(()=>{const e=[...document.querySelectorAll('a,button,[role=menuitem],[role=button],[role=link]')].find(x=>(x.textContent||'').replace(/\\s+/g,' ').trim().startsWith(${JSON.stringify(CLASSIFY)})&&x.getBoundingClientRect().width>0);e.click();return true})()`);
    await pause(1500);
    const navs = report.navigations.slice(navMark).map((n) => n.url);
    const launched = report.expected_launch.slice(launchMark);
    report.notes.push(`분류하기 누른 뒤 내비게이션: ${JSON.stringify(navs)} / 실행 기록: ${launched.length}건`);
    assert(navs.includes(CLASSIFY_URL) || launched.length > 0 || (s.classify.tag === 'a' && s.classify.href === CLASSIFY_URL),
      `${CLASSIFY_URL}로 이동을 요청한 흔적이 없음`);
    const bad = serverPaths.slice(pathMark).filter((p) => /classify|분류/i.test(decodeURIComponent(p)));
    assert.deepEqual(bad, [], '분류하기로 서버에 새 경로를 요청함');
    assert.equal(await cdp.eval('location.origin'), BASE, '분류하기를 누른 뒤 웹 화면이 다른 곳으로 바뀜');
    assert.equal(await cdp.eval('location.href'), before, '분류하기를 누른 뒤 웹 주소가 바뀜');
  });

  // ---- 0.11.0 이상 0.14.0 미만: 새 앱 안내 + 받기(서버 최신 APK 판이 0.14.0 이상일 때만, '나중에'와 무관) ----
  for (const v of ['0.11.0', '0.12.1', '0.13.0', '0.13.9']) {
    await check(`앱 ${v}, 서버 최신 0.14.0: '${UPLOAD}' 바로 아래 '${NOTICE}' + 받기(같은 출처 APK), 분류하기 없음`, async () => {
      const s = await scenario(UA.app(v));
      report.notes.push(`앱 ${v} 메뉴: ${JSON.stringify(s.items)} / 받기 ${JSON.stringify(s.download)}`);
      expectNotice(s, `앱 ${v}`, true);
    });
  }
  await check('받기 링크가 주는 바이트가 서버 최신 APK(latest.json의 크기·SHA-256)와 같음', async () => {
    const s = await scenario(UA.app('0.13.0'));
    expectNotice(s, '앱 0.13.0', true);
    const got = await cdp.eval(`fetch(${JSON.stringify(s.download.href)}).then(async r=>{const b=new Uint8Array(await r.arrayBuffer());const h=await crypto.subtle.digest('SHA-256',b);return {status:r.status,size:b.length,sha:[...new Uint8Array(h)].map(x=>x.toString(16).padStart(2,'0')).join('')}})`);
    assert.deepEqual(got, { status: 200, size: current.size, sha: current.sha256 }, '받기 바이트가 최신 APK와 다름');
  });
  await check("앱 0.13.0: 홈 띠에서 '나중에'를 눌러도 메뉴의 받기는 남음(910행: '나중에'와 무관)", async () => {
    await as(UA.app('0.13.0')); await openHome();
    const closed = await cdp.eval(`(()=>{const b=[...document.querySelectorAll('a,button')].find(x=>x.textContent.trim()==='나중에'&&x.getBoundingClientRect().width>0);if(!b)return false;b.click();return true})()`);
    report.notes.push(`나중에 누름: ${closed}`);
    assert(closed, "F18 띠의 '나중에'가 없음(판정 전제)");
    await settle();
    expectNotice(await openMenu(), '나중에 뒤', true);
  });
  await check('앱 0.13.0, 서버 최신 0.15.0(0.14.0 이상): 새 앱 안내 + 받기', async () => {
    release('0.15.0', 6);
    expectNotice(await scenario(UA.app('0.13.0')), '앱 0.13.0·서버 0.15.0', true);
  });
  for (const v of ['0.11.0', '0.12.1']) {
    await check(`앱 ${v}, 서버 최신 0.13.0(앱보다 높지만 0.14.0 미만): 새 앱 안내만, 받기 없음(910행: 받아도 분류하기를 쓸 수 없음)`, async () => {
      release('0.13.0', 4);
      expectNotice(await scenario(UA.app(v)), `앱 ${v}·서버 0.13.0`, false);
    });
  }
  await check('앱 0.13.0, 서버 최신 0.13.0(같은 판): 새 앱 안내, 받기 없음', async () => {
    expectNotice(await scenario(UA.app('0.13.0')), '앱 0.13.0·서버 0.13.0', false);
  });
  await check('앱 0.13.0, 서버에 APK 없음(latest.json 없음): 새 앱 안내, 받기 없음', async () => {
    withdraw();
    expectNotice(await scenario(UA.app('0.13.0')), '앱 0.13.0·서버 없음', false);
  });
  await check('앱 0.14.0, 서버에 APK 없음: 분류하기는 그대로(서버 상태와 무관)', async () => {
    expectClassify(await scenario(UA.app('0.14.0')), '앱 0.14.0·서버 없음');
  });

  // ---- 폭 ----
  release('0.14.0', 5);
  for (const w of [390, 360]) {
    await check(`${w}px: 앱 0.13.0 안내+받기, 앱 0.14.0 분류하기 메뉴에서 가로 넘침 없음`, async () => {
      const a = await scenario(UA.app('0.13.0'), w); expectNotice(a, `${w}px 앱 0.13.0`, true);
      assert(a.overflowX <= 0, `${w}px 앱 0.13.0 메뉴 가로 넘침 ${a.overflowX}`); await snap(`menu-0.13.0-${w}`);
      const b = await scenario(UA.app('0.14.0'), w); expectClassify(b, `${w}px 앱 0.14.0`);
      assert(b.overflowX <= 0, `${w}px 앱 0.14.0 메뉴 가로 넘침 ${b.overflowX}`); await snap(`menu-0.14.0-${w}`);
    });
  }
  await check('이 서버 밖 요청 0', async () => { assert.deepEqual(report.external, []); });
  await check('앱 콘솔 오류·예외 0(maemaemoa:// 실행 기록은 따로)', async () => { assert.deepEqual(report.console, []); });
} catch (e) {
  report.checks.push({ name: '준비', result: '실패', reason: e.message });
} finally {
  if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.ws.close(); }
  for (let i = 0; i < 30 && edge && !edgeExited; i++) await pause(100);
  if (edge && !edgeExited) edge.kill();
  if (server && !serverExited) server.kill();
  for (let i = 0; i < 50 && server && !serverExited; i++) await pause(100);
  for (let i = 0; i < 30 && (await portOpen()); i++) await pause(200);
  report.server_stopped = !(await portOpen());
  for (const dir of [profile, dataDir, apkDir]) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.notes.push(`정리 필요: ${dir}`); } }
  const failed = report.checks.filter((c) => c.result !== '통과').length;
  report.summary = `${report.checks.length - failed}개 통과, ${failed}개 실패`;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ summary: report.summary, output, checks: report.checks, external: report.external, console: report.console,
    expected_launch: report.expected_launch.length, foreign_console: report.foreign_console.length, notes: report.notes.slice(0, 12) }, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
