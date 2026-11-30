// 0.12.1 달력 일 보기 두 자리 날짜 UI 점검(Claude 검증). 기준: 앱 제보 2(GitHub #1) "30일인데 3만 보여요" — 오늘 표시 안의 두 자리 날짜 숫자가
//   갈라지거나 오늘 표시·칸 밖으로 밀리지 않아야 한다. 계약 F12 "오늘 표시"(api-contract), 총괄 배정(폭 360·384·411, 라이트·다크, 글자 1·1.3배).
// 구현 내부(클래스·변수 이름)를 보지 않고 공개 DOM·접근성 이름("YYYY년 M월 D일")·글자 위치만 본다.
// 글자 1.3배는 두 가지로 흉내 낸다.
//   (가) --fs-* 배율: 같은 출처 스타일시트의 :root 규칙에서 --fs-*로 시작하는 사용자 속성을 찾아 html 요소에 값×배율로 덮는다(프런트가 쓴 방식).
//   (나) 모든 글자: 그린 뒤 모든 요소의 계산된 글자 크기를 한꺼번에 읽어 두고 각 요소에 그 값×배율을 바로 넣는다. 안드로이드 WebView의
//        글자 확대(시스템 글꼴 크기)는 단위(px·em·변수)와 상관없이 글자를 키우므로 (가)보다 가깝다(예: 변수를 쓰지 않는 px 글자도 커진다).
//   어느 쪽도 실제 기기의 WebView 글자 확대 그 자체는 아니다(실제 기기 확인은 따로 필요).
// 실행: node tests/check_0121_calendar_day.mjs   (MOA_TEST_ROOT=후보 트리, MOA_TEST_PYTHON=python, MOA_CAL_DAY_PORT 기본 8773, 8771~8779만)
//   tests/trade_side_server.py로 임시 MOA_DATA_DIR 서버(바이트코드 안 남김)와 헤드리스 Edge를 직접 띄우고 끝나면 지운다. 결과는 TEMP moa-calday-results-*.
// 합성 자료: 계정 1, 직접 입력 거래 3건(오늘 2, 같은 달 다른 두 자리 날 1, 수량·단가·금액·실현손익 모두 null → 화면에 금융 수치 없음).
//   서울 오늘이 한 자리 날(1~9일)이면 브라우저 시계만 지난달 말일로 옮겨 "오늘"이 두 자리 날이 되게 한다(서버 시계는 그대로).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(HERE, '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const LAUNCHER = join(HERE, 'trade_side_server.py');
const PORT = Number(process.env.MOA_CAL_DAY_PORT || 8773);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python) && existsSync(LAUNCHER), 'Python(MOA_TEST_PYTHON)과 tests/trade_side_server.py가 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

// 갤럭시 폭(CSS px)과 기기 배율: 360(S 기본 FHD), 384(S24 FHD+), 411(S24 Ultra QHD+)
const SCREENS = [{ w: 360, h: 780, dsf: 3 }, { w: 384, h: 854, dsf: 2.8125 }, { w: 411, h: 915, dsf: 3.5 }];
const THEMES = ['light', 'dark'];
const SCALES = [{ label: '글자 1배', mode: null, f: 1 }, { label: '글자 1.3배(--fs-* 배율)', mode: 'vars', f: 1.3 }, { label: '글자 1.3배(모든 글자)', mode: 'all', f: 1.3 }];

const realToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const realDay = Number(realToday.slice(8));
const SHIFT_MS = realDay < 10 ? -realDay * 86400000 : 0;          // 한 자리 날이면 지난달 말일로
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date(Date.now() + SHIFT_MS));
const [Y, M, D] = today.split('-').map(Number);
const OTHER = D >= 12 ? D - 2 : 28 > D ? 28 : 11;                    // 같은 달의 다른 두 자리 날
const otherDate = `${today.slice(0, 8)}${String(OTHER).padStart(2, '0')}`;
const tag = randomBytes(2).toString('hex');

const dataDir = mkdtempSync(join(tmpdir(), 'moa-calday-data-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-calday-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-calday-results-'));
const report = { spec: '앱 제보 2(GitHub #1)·계약 F12 오늘 표시, 0.12.1', base: BASE, root: ROOT, today, real_today: realToday, clock_shift_days: SHIFT_MS / 86400000,
  other_day: otherDate, checks: [], matrix: [], reference: [], console: [], foreign_console: [], external: [], notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 10000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { try { const v = await action(); if (v) return v; } catch { /* 재시도 */ } await pause(100); }
  throw new Error(message);
}
async function portOpen() { try { await fetch(`${BASE}/api/auth/status`); return true; } catch { return false; } }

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
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`페이지 평가 실패: ${r.exceptionDetails.exception?.description?.slice(0, 200) || r.exceptionDetails.text}`);
    return r.result.value;
  }
  // 페이지 함수는 함수 글자로 넘긴다(페이지 안 eval을 쓰지 않는다: 앱 CSP).
  call(fn, arg) { return this.eval(`(${fn.toString()})(${JSON.stringify(arg ?? null)})`); }
}

let server, edge, cdp, serverExited = false, edgeExited = false;
async function snap(name) { try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ } }
async function check(name, fn) {
  try { await fn(); report.checks.push({ name, result: '통과' }); }
  catch (e) { report.checks.push({ name, result: '실패', reason: e.message }); await snap(`fail-${report.checks.length}`); }
}
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`), '화면 전환이 끝나지 않음', 8000);
  await pause(150);
}
async function open(hash) {
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?ts=${Date.now()}${hash}` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), `${hash} 로드 실패`);
  await cdp.eval('document.fonts.ready.then(()=>true)');
  await pause(300);
  await settle();
}
const api = (method, path, body) => cdp.eval(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ''}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);
async function overflow() { return cdp.eval('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-window.innerWidth'); }
async function screen({ w, h, dsf }, theme) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dsf, mobile: true });
  await cdp.send('Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: theme }] });
}

// ---- 페이지 안 함수(공개 DOM만) ----
// 이 달의 날짜 칸: 접근성 이름(aria-label, 없으면 글자)이 "YYYY년 M월 D일"로 시작하는 보이는 칸. 칸마다 날짜 숫자 글자 마디를 찾아
// 줄 수(글자 사각형의 서로 다른 윗변 수), 숫자를 품은 요소(오늘이면 오늘 표시) 안에 있는지, 칸 안에 있는지를 잰다.
function dayCells({ y, m }) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden],[aria-hidden="true"]'); };
  const RE = /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/;
  const within = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
  const alpha = (c) => { const p = /rgba?\(([^)]+)\)/.exec(c || ''); if (!p) return 0; const v = p[1].split(',').map(Number); return v.length > 3 ? v[3] : 1; };
  const box = (r) => ({ l: +r.left.toFixed(1), r: +r.right.toFixed(1), t: +r.top.toFixed(1), b: +r.bottom.toFixed(1), w: +(r.right - r.left).toFixed(1), h: +(r.bottom - r.top).toFixed(1) });
  const out = [];
  for (const e of document.querySelectorAll('button,[role=gridcell],a,td')) {
    if (!vis(e)) continue;
    const name = (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim();
    const mm = RE.exec(name);
    if (!mm || Number(mm[1]) !== y || Number(mm[2]) !== m) continue;
    const day = Number(mm[3]);
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    let node = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent.trim() === String(day)) { node = n; break; }
    const cell = e.getBoundingClientRect();
    if (!node) { out.push({ day, name, missing: true }); continue; }
    const range = document.createRange(); range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((q) => q.width > 0 && q.height > 0);
    const u = rects.reduce((a, q) => ({ left: Math.min(a.left, q.left), right: Math.max(a.right, q.right), top: Math.min(a.top, q.top), bottom: Math.max(a.bottom, q.bottom) }),
      { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
    const holder = node.parentElement;
    const hs = getComputedStyle(holder);
    out.push({ day, name: name.slice(0, 40), lines: new Set(rects.map((q) => Math.round(q.top))).size, insideHolder: within(u, holder.getBoundingClientRect()),
      insideCell: within(u, cell), text: box(u), holder: box(holder.getBoundingClientRect()), cell: box(cell), fontSize: hs.fontSize, fontWeight: hs.fontWeight,
      marker: alpha(hs.backgroundColor) > 0.2, current: e.getAttribute('aria-current'), pressed: e.getAttribute('aria-pressed') || e.getAttribute('aria-selected') });
  }
  const bg = getComputedStyle(document.body).backgroundColor;
  const rgb = (/rgba?\(([^)]+)\)/.exec(bg) || [0, '255,255,255'])[1].split(',').map(Number);
  return { cells: out, bodyLuminance: +((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255).toFixed(2) };
}
// (가) --fs-* 배율: 같은 출처 스타일시트의 :root 규칙(미디어 규칙 안 포함)에서 --fs-* 이름과 값을 모아 html 요소에 값×배율로 덮는다.
function scaleVars(f) {
  const found = {};
  const walk = (rules) => { for (const r of rules) {
    if (r.cssRules && !r.selectorText) walk(r.cssRules);
    else if (r.selectorText && /(^|,)\s*:root\b/.test(r.selectorText)) for (const p of r.style) if (p.startsWith('--fs-')) found[p] = r.style.getPropertyValue(p).trim();
  } };
  for (const s of document.styleSheets) { try { walk(s.cssRules); } catch { /* 다른 출처는 읽지 못함 */ } }
  for (const [p, v] of Object.entries(found)) document.documentElement.style.setProperty(p, `calc(${v} * ${f})`);
  return Object.keys(found);
}
// (나) 모든 글자: 먼저 모든 요소의 계산된 글자 크기를 읽고(바꾸기 전), 그다음 각 요소에 그 값×배율을 넣는다(em 자식이 두 번 커지지 않게).
function scaleAll(f) {
  const els = [document.documentElement, ...document.querySelectorAll('body, body *')];
  const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
  els.forEach((e, i) => { if (sizes[i] > 0) e.style.setProperty('font-size', `${(sizes[i] * f).toFixed(2)}px`, 'important'); });
  return els.length;
}

async function dayView() {
  const have = async () => (await cdp.call(dayCells, { y: Y, m: M })).cells.length >= 28;
  if (!(await have())) {
    await cdp.eval(`(()=>{const b=[...document.querySelectorAll('button,[role=tab],[role=radio]')].find(e=>(e.getAttribute('aria-label')||e.textContent||'').trim()==='일'&&e.getBoundingClientRect().width>0&&!e.closest('[inert]'));if(b)b.click();return true})()`);
    await settle();
  }
  await until(have, `일 보기에 ${Y}년 ${M}월 날짜 칸이 없음`);
}
async function applyScale(scale) {
  if (scale.mode === 'vars') { const names = await cdp.call(scaleVars, scale.f); assert(names.length > 0, ':root의 --fs-* 변수를 찾지 못함'); report.notes.push(`--fs-* 변수: ${names.join(' ')}`); }
  if (scale.mode === 'all') await cdp.call(scaleAll, scale.f);
  await settle();
}
function judge(m, label) {
  const t = m.cells.find((c) => c.day === D);
  assert(t && !t.missing, `${label}: 오늘(${today}) 칸이나 날짜 숫자를 찾지 못함`);
  assert(t.marker || t.current === 'date', `${label}: 오늘 칸에 오늘 표시가 없음 ${JSON.stringify(t)}`);
  assert.equal(t.lines, 1, `${label}: 오늘 '${D}'가 ${t.lines}줄로 갈라짐 ${JSON.stringify(t)}`);
  assert(t.insideHolder, `${label}: 오늘 '${D}' 글자가 오늘 표시 밖으로 나감 ${JSON.stringify(t)}`);
  assert(t.insideCell, `${label}: 오늘 '${D}' 글자가 칸 밖(잘림) ${JSON.stringify(t)}`);
  const two = m.cells.filter((c) => c.day >= 10);
  // 표시(배경)가 있는 요소일 때만 "표시 안"을 본다. 배경 없는 날짜 숫자는 고정 줄 높이(18px)보다 글자 상자가 커도 보이는 차이가 없다(칸 안 판정이 잘림을 본다).
  const bad = two.filter((c) => c.missing || c.lines !== 1 || !c.insideCell || (c.marker && !c.insideHolder)).map((c) => `${c.day}일 ${JSON.stringify(c)}`);
  assert.equal(two.length, new Date(Date.UTC(Y, M, 0)).getUTCDate() - 9, `${label}: 10일~말일 칸 수`);
  assert.deepEqual(bad, [], `${label}: 두 자리 날짜가 갈라지거나 칸 밖으로 나감`);
}

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  const env = { ...process.env, MOA_TEST_ROOT: ROOT, MOA_DATA_DIR: dataDir, MOA_UI_PORT: String(PORT), MOA_UI_OCR_TEXT: '', MOA_OCR: 'off', PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of Object.keys(env)) if (name.startsWith('MOA_GITHUB')) delete env[name];
  server = spawn(python, [LAUNCHER], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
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
  for (const d of ['Page', 'Runtime', 'Log', 'Debugger']) await cdp.send(`${d}.enable`);
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  if (SHIFT_MS) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
    `(()=>{const O=Date,off=${SHIFT_MS};class S extends O{constructor(...a){if(a.length)super(...a);else super(O.now()+off);}static now(){return O.now()+off;}}globalThis.Date=S;})();` });
  await screen(SCREENS[0], 'light');
  // 이 서버 밖 요청은 막고 센다. 앱 응답은 건드리지 않는다.
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    if (!request.url.startsWith(BASE) && !/^(data|blob):/.test(request.url)) {
      report.external.push(request.url.slice(0, 120)); cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); return;
    }
    cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  cdp.on('Runtime.exceptionThrown', (p) => report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => ['error', 'assert'].includes(p.type) && report.console.push(`console.${p.type}: ${String(p.args?.[0]?.value ?? '').slice(0, 160)}`));
  cdp.on('Log.entryAdded', async ({ entry }) => {
    if (entry.level !== 'error' || /icon from the Manifest/i.test(entry.text)) return;
    const frame = entry.stackTrace?.callFrames?.[0];
    const url = entry.url || frame?.url || '';
    if (!url.startsWith(BASE)) {        // 앱 출처 밖 스크립트의 기록은 따로 남긴다(check_f18_update_ui.mjs와 같음)
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.slice(0, 160)).catch(() => '');
      report.foreign_console.push({ text: entry.text.slice(0, 120), url, source_head: head });
      return;
    }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 160)} ${url}`);
  });

  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  assert.equal((await api('POST', '/api/auth/setup', { username: `calday-${tag}`, password: randomBytes(12).toString('hex') })).status, 200, '합성 계정 실패');
  for (const [date, n, side] of [[today, 1, 'buy'], [today, 2, 'sell'], [otherDate, 3, 'buy']]) {
    const r = await api('POST', '/api/trades', { date, instrument: `합성종목${n}${tag}`, side, quantity: null, price: null, amount: null, realized_pnl: null, asset_id: null, note: '' });
    assert.equal(r.status, 200, `합성 거래 실패 ${JSON.stringify(r).slice(0, 160)}`);
  }
  report.seed = { trades: [today, today, otherDate], numbers: '수량·단가·금액·실현손익 모두 null' };

  for (const sc of SCREENS) for (const theme of THEMES) for (const scale of SCALES) {
    const label = `${sc.w}px ${theme === 'dark' ? '다크' : '라이트'} ${scale.label}`;
    await check(`${label}: 오늘 '${D}' 한 줄·오늘 표시 안·칸 안, 10일~말일 모두 한 줄·칸 안, 가로 넘침 없음`, async () => {
      await screen(sc, theme);
      await open('#/calendar');
      await dayView();
      await applyScale(scale);
      const m = await cdp.call(dayCells, { y: Y, m: M });
      const t = m.cells.find((c) => c.day === D);
      report.matrix.push({ label, luminance: m.bodyLuminance, today: t });
      assert(theme === 'dark' ? m.bodyLuminance < 0.5 : m.bodyLuminance > 0.5, `${label}: 테마가 적용되지 않음(바탕 밝기 ${m.bodyLuminance})`);
      judge(m, label);
      assert((await overflow()) <= 0, `${label}: 가로 넘침`);
      await snap(`cal-${sc.w}-${theme}-${scale.mode || 'x1'}`);
    });
  }

  for (const theme of THEMES) {
    const label = `360px ${theme === 'dark' ? '다크' : '라이트'} 글자 1.3배(모든 글자), 다른 날(${OTHER}일)을 고른 뒤`;
    await check(`${label}: 고른 두 자리 날짜와 오늘 모두 한 줄·칸 안`, async () => {
      await screen(SCREENS[0], theme);
      await open('#/calendar');
      await dayView();
      await cdp.eval(`(()=>{const re=/^${Y}년\\s*${M}월\\s*${OTHER}일/;const e=[...document.querySelectorAll('button,[role=gridcell],a,td')].find(x=>re.test((x.getAttribute('aria-label')||x.textContent||'').replace(/\\s+/g,' ').trim())&&x.getBoundingClientRect().width>0&&!x.closest('[inert],[aria-hidden="true"]'));if(!e)throw new Error('${OTHER}일 칸 없음');e.click();return true})()`);
      await settle();
      await applyScale(SCALES[2]);
      const m = await cdp.call(dayCells, { y: Y, m: M });
      const o = m.cells.find((c) => c.day === OTHER);
      report.matrix.push({ label, other: o });
      assert(o && !o.missing && o.lines === 1 && o.insideCell && (!o.marker || o.insideHolder), `${label}: ${OTHER}일 ${JSON.stringify(o)}`);
      assert.equal(o.pressed, 'true', `${label}: 누른 ${OTHER}일이 고른 상태가 아님(판정 전제)`);
      judge(m, label);
      await snap(`cal-360-${theme}-selected-${OTHER}`);
    });
  }

  // 참고(판정 아님): 안드로이드가 허용하는 더 큰 글자(1.5·2배, 모든 글자 방식, 360px 라이트)에서 오늘 숫자
  for (const f of [1.5, 2]) {
    try {
      await screen(SCREENS[0], 'light');
      await open('#/calendar');
      await dayView();
      await applyScale({ mode: 'all', f });
      const t = (await cdp.call(dayCells, { y: Y, m: M })).cells.find((c) => c.day === D);
      report.reference.push({ scale: f, today: t, overflow: await overflow() });
      await snap(`ref-360-light-x${f}`);
    } catch (e) { report.reference.push({ scale: f, error: e.message }); }
  }

  await check('이 서버 밖 요청 0', async () => { assert.deepEqual(report.external, []); });
  await check('앱 콘솔 오류·예외 0', async () => { assert.deepEqual(report.console, []); });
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
  for (const dir of [profile, dataDir]) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.notes.push(`정리 필요: ${dir}`); } }
  const failed = report.checks.filter((c) => c.result !== '통과').length;
  report.summary = `${report.checks.length - failed}개 통과, ${failed}개 실패`;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ summary: report.summary, output, checks: report.checks, reference: report.reference, external: report.external,
    console: report.console, foreign_console: report.foreign_console, notes: report.notes.slice(0, 5) }, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
