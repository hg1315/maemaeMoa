// 종목 지도 설정 기억 UI 점검(Claude 검증). 기준: 계약 '종목 지도' 절 530·531행(main 4b72a1b, 0.13.0)
//   530 "지도에서 마지막으로 고른 기간·크기 기준·색 기준·범위를 이 기기의 브라우저 저장소(localStorage)에 기억한다. 서버에는 저장하지 않는다.
//        주소에 이 값이 없이 지도를 열면(하단 탭·홈·다른 화면에서 들어올 때) 기억한 값으로 연다. 주소에 값이 있으면 주소가 우선하고, 그 값을 새로 기억한다.
//        모르는 값·깨진 기억은 버리고 기본값으로 연다. 저장소를 못 쓰면 기억 없이 지금처럼 동작한다. 종목 화면의 지도/목록 전환도 같은 방식으로 기억한다."
//   531 "#/instruments?view=map|list&period=today|month|year|all&size=cost|buy|trades&color=rate|pnl&scope=all|confirmed. 칩을 바꾸면 기본값까지
//        모든 값을 주소에 싣는다. 범위(scope)는 지도에 칩이 없고 다른 화면의 링크로 정해지며, confirmed이면 지도 위에 '확인된 거래만 · 전체 거래로 보기'.
//        모르는 값(예: period=3m)은 그 칸이 주소에 없는 것으로 보고 기억한 값, 기억도 없으면 기본값. 로그아웃해도 지도·정렬 기억은 지우지 않는다."
//   기본값: 지도(종목 둘 이상), 기간 누적(F14), 크기 보유 원가, 색 실현 수익률, 범위 all.
// 구현 내부(클래스·저장소 키 이름)를 보지 않는다. 칩은 계약 이름 글자와 aria-pressed/selected/checked·선택된 option으로 읽는다.
//   "깨진 기억"은 칩을 고르기 전후 localStorage를 비교해 바뀐 키만 망가뜨린다(키 이름을 미리 알 필요 없음).
// 실행: node tests/check_map_memory_ui.mjs  (MOA_TEST_ROOT=후보, MOA_TEST_PYTHON=python, MOA_MAP_UI_PORT 기본 8774, 8771~8779만)
//   tests/trade_side_server.py(바이트코드 안 남김)로 임시 MOA_DATA_DIR 서버, 헤드리스 Edge. 결과는 TEMP moa-mapmem-results-*.
// 합성 자료: 계정 1, 직접 입력 거래 2건(종목 2), 가짜 인식기로 만든 자동 인식 매수 1건(확인 전 — scope=confirmed와 all이 달라지게).
//   모든 거래의 수량·단가·금액·실현손익은 null(화면에 금융 수치 없음).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(HERE, '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const LAUNCHER = join(HERE, 'trade_side_server.py');
const PORT = Number(process.env.MOA_MAP_UI_PORT || 8774);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python) && existsSync(LAUNCHER), 'Python(MOA_TEST_PYTHON)과 tests/trade_side_server.py가 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

const GROUPS = { view: ['지도', '목록'], period: ['오늘', '이번 달', '올해', '누적'], size: ['보유 원가', '매수 금액', '거래 수'], color: ['실현 수익률', '실현손익'] };
// 계약 531행의 칩 이름 ↔ 주소 값
const TOKENS = { view: { 지도: 'map', 목록: 'list' }, period: { 오늘: 'today', '이번 달': 'month', 올해: 'year', 누적: 'all' },
  size: { '보유 원가': 'cost', '매수 금액': 'buy', '거래 수': 'trades' }, color: { '실현 수익률': 'rate', 실현손익: 'pnl' } };
const DEFAULTS = { view: '지도', period: '누적', size: '보유 원가', color: '실현 수익률', scope: false };
const A = { period: '이번 달', size: '거래 수', color: '실현손익' };
const B = { period: '올해', size: '매수 금액', color: '실현 수익률' };
const query = (s, scope = 'all') => `view=${TOKENS.view[s.view || '지도']}&period=${TOKENS.period[s.period]}&size=${TOKENS.size[s.size]}&color=${TOKENS.color[s.color]}&scope=${scope}`;
const tag = randomBytes(2).toString('hex');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const AUTO_NAME = `합성종목바${tag}`;
const OCR_TEXT = ['체결 내역', AUTO_NAME, '체결일 일평균체결단가 체결수량 체결금액', '구분 평균매수단가 잔고수량 손익금액(수익률)',
  '2026.01.29 100 3 300', '매수 100 3 -'].join('\n');

const dataDir = mkdtempSync(join(tmpdir(), 'moa-mapmem-data-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-mapmem-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-mapmem-results-'));
const report = { spec: "계약 '종목 지도' 530·531행(main 4b72a1b)", base: BASE, root: ROOT, checks: [], console: [], foreign_console: [], external: [],
  requests: [], dialogs: [], notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 10000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { try { const v = await action(); if (v) return v; } catch { /* 재시도 */ } await pause(100); }
  throw new Error(message);
}
async function portOpen() { try { await fetch(`${BASE}/api/auth/status`); return true; } catch { return false; } }
function crc32(buf) { let crc = ~0; for (const b of buf) { crc ^= b; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (~crc) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function syntheticPng(w, h, seed) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = (x * 7 + seed) & 255; raw[o + 1] = (y * 5) & 255; raw[o + 2] = ((x + y) * 3) & 255; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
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
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`페이지 평가 실패: ${r.exceptionDetails.exception?.description?.slice(0, 200) || r.exceptionDetails.text}`);
    return r.result.value;
  }
  call(fn, ...args) { return this.eval(`(${fn.toString()})(${args.map((a) => JSON.stringify(a ?? null)).join(',')})`); }
}

let server, edge, cdp, serverExited = false, edgeExited = false, phase = 'setup';
async function snap(name) { try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ } }
async function check(name, fn) {
  try { await fn(); report.checks.push({ name, result: '통과' }); }
  catch (e) { report.checks.push({ name, result: '실패', reason: e.message }); await snap(`fail-${report.checks.length}`); }
}
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`), '화면 전환이 끝나지 않음', 8000).catch(() => {});
  await pause(300);
}
async function open(hash) {
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?ts=${Date.now()}${hash}` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), `${hash} 로드 실패`);
  await pause(600); await settle();
}
async function reload() {
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.reload', { ignoreCache: true });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), '새로 고침 실패');
  await pause(600); await settle();
}
const api = (method, path, body) => cdp.eval(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ''}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);
const hashQuery = (h) => Object.fromEntries(new URLSearchParams((h.split('?')[1] || '')));

// ---- 페이지 안 함수(공개 DOM만) ----
// 보이는 main 안에서 계약 이름 글자와 정확히 같은 칩(button·tab·radio·option·label·checkbox)을 찾아 무리마다 빠진 이름과 켜진 이름을 돌려준다.
// 범위: 지도 위 '확인된 거래만' 글자와 '전체 거래로 보기' 링크(계약 531행).
function mapControls(GROUPS) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const txt = (e) => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim();
  const main = [...document.querySelectorAll('main')].find(vis) || document.body;
  const on = (e) => { if (e.tagName === 'OPTION') return e.selected; if (e.tagName === 'LABEL') return !!e.control?.checked; if (e.tagName === 'INPUT') return e.checked;
    return ['aria-pressed', 'aria-selected', 'aria-checked'].some((a) => e.getAttribute(a) === 'true') || ['true', 'page'].includes(e.getAttribute('aria-current')); };
  const shown = (e) => (e.tagName === 'OPTION' ? vis(e.closest('select')) : vis(e));
  // 지도/목록은 링크(aria-current), 기간·크기·색은 select의 option일 수 있다(0.13.0 실행에서 확인).
  const cands = [...main.querySelectorAll('button,a,[role=link],[role=tab],[role=radio],[role=switch],[role=checkbox],option,label,input[type=checkbox],input[type=radio]')].filter(shown);
  const out = {};
  for (const [g, labels] of Object.entries(GROUPS)) {
    const found = labels.map((l) => ({ l, els: cands.filter((e) => txt(e) === l) }));
    out[g] = { missing: found.filter((f) => !f.els.length).map((f) => f.l), on: found.filter((f) => f.els.some(on)).map((f) => f.l) };
  }
  const allLink = [...main.querySelectorAll('a,button,[role=link],[role=button]')].filter(vis).find((e) => txt(e).includes('전체 거래로 보기'));
  out.scope = { banner: (main.innerText || '').includes('확인된 거래만'), allLink: !!allLink };
  return out;
}
function chooseControl(label) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const txt = (e) => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim();
  const main = [...document.querySelectorAll('main')].find(vis) || document.body;
  const cands = [...main.querySelectorAll('button,[role=tab],[role=radio],[role=switch],[role=checkbox],option,label,input[type=checkbox],input[type=radio],a,[role=link]')]
    .filter((e) => (e.tagName === 'OPTION' ? vis(e.closest('select')) : vis(e)));
  const e = cands.find((x) => txt(x) === label) || cands.find((x) => ['A', 'BUTTON'].includes(x.tagName) && txt(x).includes(label));
  if (!e) throw new Error(`단추 없음: ${label}`);
  if (e.tagName === 'OPTION') { const s = e.closest('select'); s.value = e.value; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); return 'option'; }
  e.scrollIntoView({ block: 'center' }); e.click(); return e.tagName.toLowerCase();
}
function storageSnapshot() { try { return Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])); } catch (e) { return { __error: String(e) }; } }

async function state(label) {
  // 지도/목록 전환만 늘 있다. 기간·크기·색 칩은 지도 보기에만 있다(목록 보기는 종목 목록, 0.13.0 실행에서 확인). 지도 보기면 기간 칩이 그려질 때까지 기다린다.
  const c = await until(async () => { const v = await cdp.call(mapControls, GROUPS); return v.view.missing.length === 0 && (!v.view.on.includes('지도') || v.period.missing.length === 0) ? v : null; },
    `${label}: 종목 화면의 지도/목록 전환(지도면 기간 칩까지)이 보이지 않음`);
  const one = (g) => (c[g].on.length === 1 ? c[g].on[0] : c[g].missing.length === GROUPS[g].length ? null : `?${JSON.stringify(c[g].on)}`);
  return { view: one('view'), period: one('period'), size: one('size'), color: one('color'), scope: c.scope.banner, allLink: c.scope.allLink, raw: c };
}
function same(s, want, label) {
  const got = Object.fromEntries(Object.keys(want).map((k) => [k, s[k]]));
  assert.deepEqual(got, want, `${label}: 설정이 다름 ${JSON.stringify(s.raw)}`);
}
async function choose(settings) {
  for (const k of ['view', 'period', 'size', 'color']) if (settings[k]) { await cdp.call(chooseControl, settings[k]); await settle(); }
}
async function viaTab() {
  await cdp.eval(`location.hash='#/home'`); await pause(800); await settle();
  await until(() => cdp.eval(`location.hash.startsWith('#/home')`), '홈으로 가지 못함');
  await cdp.eval(`(()=>{const e=[...document.querySelectorAll('a,button,[role=tab],[role=link]')].find(x=>(x.textContent||'').replace(/\\s+/g,' ').trim()==='종목'&&x.getBoundingClientRect().top>innerHeight*0.6&&x.getBoundingClientRect().width>0&&!x.closest('[inert],[hidden]'));if(!e)throw new Error('하단 탭 종목 없음');e.click();return true})()`);
  await until(() => cdp.eval(`location.hash.startsWith('#/instruments')`), '하단 탭으로 종목 화면에 가지 못함');
  await pause(600); await settle();
  return cdp.eval('location.hash');
}

let account;
try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  const env = { ...process.env, MOA_TEST_ROOT: ROOT, MOA_DATA_DIR: dataDir, MOA_UI_PORT: String(PORT), MOA_UI_OCR_TEXT: OCR_TEXT, MOA_OCR: 'off', PYTHONDONTWRITEBYTECODE: '1' };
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
  for (const d of ['Page', 'Runtime', 'Log', 'Network', 'Debugger']) await cdp.send(`${d}.enable`);
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  // 로그아웃 확인 창이 뜨면 받아들이고 남긴다(창이 떠 있으면 다음 명령이 막힌다).
  cdp.on('Page.javascriptDialogOpening', ({ message, type }) => { report.dialogs.push(`${type}: ${message.slice(0, 80)}`); cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    if (!request.url.startsWith(BASE) && !/^(data|blob):/.test(request.url)) {
      report.external.push(request.url.slice(0, 120)); cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); return;
    }
    cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  // 지도 단계의 서버 요청을 모두 남긴다(설정을 서버로 보내는지 보려고). 로그아웃·로그인 단계('auth')는 따로 둔다.
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    if (phase === 'map' && request.url.startsWith(`${BASE}/api/`)) report.requests.push({ method: request.method, url: request.url.slice(BASE.length), body: (request.postData || '').slice(0, 200) });
  });
  cdp.on('Runtime.exceptionThrown', (p) => phase !== 'setup' && report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => phase !== 'setup' && ['error', 'assert'].includes(p.type) && report.console.push(`console.${p.type}: ${String(p.args?.[0]?.value ?? '').slice(0, 160)}`));
  cdp.on('Log.entryAdded', async ({ entry }) => {
    if (phase === 'setup' || entry.level !== 'error' || /icon from the Manifest/i.test(entry.text)) return;
    const frame = entry.stackTrace?.callFrames?.[0];
    const url = entry.url || frame?.url || '';
    if (!url.startsWith(BASE)) {        // 앱 출처 밖 스크립트의 기록은 따로(check_f18_update_ui.mjs와 같음)
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.slice(0, 160)).catch(() => '');
      report.foreign_console.push({ text: entry.text.slice(0, 120), url, source_head: head });
      return;
    }
    // 로그아웃 뒤 첫 화면의 인증 확인 401은 앱 오류가 아니다(auth 단계에서만 따로 남김).
    if (phase === 'auth' && /401/.test(entry.text)) { report.notes.push(`auth 단계 기록: ${entry.text.slice(0, 120)}`); return; }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 160)} ${url}`);
  });

  // ---- 합성 자료 ----
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  account = { username: `mapmem-${tag}`, password: randomBytes(12).toString('hex') };
  assert.equal((await api('POST', '/api/auth/setup', account)).status, 200, '합성 계정 실패');
  for (const [n, side] of [['사', 'buy'], ['아', 'sell']]) {
    const r = await api('POST', '/api/trades', { date: today, instrument: `합성종목${n}${tag}`, side, quantity: null, price: null, amount: null, realized_pnl: null, asset_id: null, note: '' });
    assert.equal(r.status, 200, `합성 거래 실패 ${JSON.stringify(r).slice(0, 160)}`);
  }
  const png = syntheticPng(90, 200, randomBytes(1)[0]).toString('base64');
  const up = await cdp.eval(`(async()=>{const b=Uint8Array.from(atob(${JSON.stringify(png)}),c=>c.charCodeAt(0));const f=new FormData();
    f.append('files',new Blob([b],{type:'image/png'}),'synthetic-map.png');const r=await fetch('/api/assets',{method:'POST',body:f});return {status:r.status,body:await r.json()};})()`);
  assert.equal(up.status, 200, '자동 인식용 캡처 올리기 실패');
  const made = await until(async () => { const r = await api('GET', `/api/trades?asset_id=${up.body.items[0].id}`); return r.body?.items?.length ? r.body.items : null; },
    '가짜 인식기로 자동 인식 거래가 만들어지지 않음', 10000);
  const patched = await api('PATCH', `/api/trades/${made[0].id}`, { date: today, instrument: AUTO_NAME, quantity: null, price: null, amount: null, realized_pnl: null });
  assert.equal(patched.status, 200, '자동 거래 수치 지우기 실패');
  assert.deepEqual([patched.body.source, patched.body.status], ['auto', 'needs_review'], '시험 전제: source auto·확인 전');
  report.seed = { trades: '직접 입력 2(종목 2) + 자동 인식 1(확인 전)', numbers: '모든 수치 null' };
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'local_storage' });
  phase = 'map';

  let changedKeys = [];
  await check('기억 없이 처음 열면 기본값: 지도·누적·보유 원가·실현 수익률·범위 전체(확인된 거래만 표시 없음)', async () => {
    await open('#/instruments');
    same(await state('처음'), DEFAULTS, '처음');
    await snap('defaults');
  });
  await check('칩(이번 달·거래 수·실현손익)을 바꾸면 주소에 기본값까지 다섯 값, 홈을 거쳐 하단 탭으로 다시 들어오면 그 설정', async () => {
    const before = await cdp.call(storageSnapshot);
    await choose(A);
    same(await state('고른 직후'), { view: '지도', ...A, scope: false }, '고른 직후');
    const h = await cdp.eval('location.hash');
    report.notes.push(`칩을 고른 뒤 주소: ${h}`);
    assert.deepEqual(hashQuery(h), hashQuery(`?${query(A)}`), `주소 쿼리가 계약 531행과 다름(칩을 바꾸면 기본값까지 모든 값) — ${h}`);
    const after = await cdp.call(storageSnapshot);
    changedKeys = Object.keys(after).filter((k) => after[k] !== before[k]);
    report.notes.push(`칩으로 바뀐 localStorage 키 수: ${changedKeys.length}`);
    const back = await viaTab();
    report.notes.push(`하단 탭으로 연 주소: ${back}`);
    same(await state('하단 탭으로 다시'), { view: '지도', ...A, scope: false }, '하단 탭으로 다시');
    await snap('remembered-tab');
  });
  await check('새로 고침 뒤에도 유지(지금 주소 그대로, 값 없는 #/instruments 새로 열기 둘 다)', async () => {
    await reload();
    same(await state('새로 고침'), { view: '지도', ...A }, '새로 고침');
    await open('#/instruments');
    same(await state('값 없는 주소로 새로 열기'), { view: '지도', ...A }, '값 없는 주소로 새로 열기');
  });
  await check('지도/목록 전환도 기억: 목록을 고르면 주소 view=list, 홈을 거쳐 탭으로 와도·새로 열어도 목록', async () => {
    await choose({ view: '목록' });
    assert.equal((await state('목록 고른 직후')).view, '목록');
    assert.equal(hashQuery(await cdp.eval('location.hash')).view, 'list', '목록을 골라도 주소 view=list가 아님');
    await viaTab();
    assert.equal((await state('하단 탭으로 다시')).view, '목록', '하단 탭으로 다시 들어오면 목록이 아님');
    await open('#/instruments');
    assert.equal((await state('새로 열기')).view, '목록', '새로 열면 목록이 아님');
    await choose({ view: '지도' });
    assert.equal((await state('지도로 되돌림')).view, '지도');
  });
  await check('주소 우선: B를 기억한 상태에서 A 값의 주소를 열면 A, 그 뒤 값 없이 들어와도 A(새로 기억)', async () => {
    await open('#/instruments');
    await choose(B);
    same(await state('B로 바꿈'), { view: '지도', ...B }, 'B로 바꿈');
    await open(`#/instruments?${query(A)}`);
    same(await state('A 주소로 열기'), { view: '지도', ...A, scope: false }, 'A 주소로 열기(주소 우선)');
    await viaTab();
    same(await state('주소 값을 새로 기억'), { view: '지도', ...A, scope: false }, '주소로 연 값을 새로 기억(하단 탭)');
  });
  await check('일부 값만 있는 주소: period=year만 주소에서, 나머지는 기억(A), 그 기간도 새로 기억', async () => {
    await open('#/instruments?period=year');
    same(await state('period=year'), { view: '지도', period: '올해', size: A.size, color: A.color }, 'period=year만 있는 주소');
    await viaTab();
    assert.equal((await state('하단 탭으로 다시')).period, '올해', '주소로 연 기간(올해)을 새로 기억하지 않음');
  });
  await check('모르는 값(period=3m·size=zzz)은 기억한 값, 아는 값(color=rate)은 주소', async () => {
    await open('#/instruments?period=3m&size=zzz&color=rate');
    same(await state('모르는 값'), { period: '올해', size: A.size, color: '실현 수익률' }, '모르는 값은 기억(올해·거래 수), 아는 값은 주소(실현 수익률)');
  });
  await check('범위: scope=confirmed 링크면 지도 위 확인된 거래만·전체 거래로 보기, 지도 조회도 scope=confirmed, 값 없이 들어와도 기억, 전체 거래로 보기를 누르면 all', async () => {
    const mark = report.requests.length;
    await open('#/instruments?scope=confirmed');
    const s = await state('scope=confirmed');
    assert(s.scope && s.allLink, `scope=confirmed인데 '확인된 거래만 · 전체 거래로 보기'가 없음 ${JSON.stringify(s.raw.scope)}`);
    const reqs = report.requests.slice(mark).filter((r) => r.url.startsWith('/api/instruments/map'));
    assert(reqs.length && reqs.every((r) => new URL(r.url, BASE).searchParams.get('scope') === 'confirmed'), `지도 조회가 scope=confirmed가 아님 ${JSON.stringify(reqs)}`);
    await snap('scope-confirmed');
    await viaTab();
    assert((await state('하단 탭으로 다시')).scope, '값 없이 들어오면 범위(confirmed)를 기억하지 않음');
    await cdp.call(chooseControl, '전체 거래로 보기'); await settle();
    const after = await state('전체 거래로 보기 누름');
    assert(!after.scope, "'전체 거래로 보기'를 눌러도 확인된 거래만 표시가 남음");
    assert.notEqual(hashQuery(await cdp.eval('location.hash')).scope, 'confirmed', '전체 거래로 보기 뒤 주소가 아직 scope=confirmed');
    await viaTab();
    assert(!(await state('하단 탭으로 다시')).scope, '전체로 바꾼 범위를 기억하지 않음');
  });
  await check('기억이 없으면 모르는 값(period=3m)은 기본값(누적)', async () => {
    await cdp.send('Page.navigate', { url: 'about:blank' });
    await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'local_storage' });
    await open('#/instruments?period=3m');
    same(await state('기억 없음 period=3m'), DEFAULTS, '기억 없음 period=3m');
  });
  await check('화면에서 로그아웃하고 다시 로그인해도 지도·캡처 정렬 기억은 남음', async () => {
    await open('#/instruments');
    await choose(A);
    await open('#/captures');
    await cdp.call(chooseControl, '올린 순'); await settle();
    assert(await cdp.eval(`[...document.querySelectorAll('[aria-pressed="true"],[aria-selected="true"],[aria-checked="true"],[aria-current="true"],[aria-current="page"]')].some(e=>e.textContent.replace(/\\s+/g,' ').trim()==='올린 순')`), '캡처 탭에서 올린 순을 고르지 못함');
    phase = 'auth';
    try {
      await open('#/settings');
      await cdp.call(chooseControl, '로그아웃'); await settle();
      await until(async () => (await cdp.eval(`fetch('/api/auth/status').then(r=>r.json())`))?.authenticated === false, '화면에서 로그아웃되지 않음');
      report.notes.push(`로그아웃 확인 창: ${JSON.stringify(report.dialogs)}`);
      const login = await api('POST', '/api/auth/login', account);
      assert.equal(login.status, 200, '다시 로그인 실패');
    } finally { phase = 'map'; }
    await open('#/instruments');
    same(await state('로그아웃 뒤'), { view: '지도', ...A }, '로그아웃 뒤 지도 기억');
    await open('#/captures');
    assert(await until(() => cdp.eval(`[...document.querySelectorAll('[aria-pressed="true"],[aria-selected="true"],[aria-checked="true"],[aria-current="true"],[aria-current="page"]')].some(e=>e.textContent.replace(/\\s+/g,' ').trim()==='올린 순')`), '로그아웃 뒤 캡처 정렬이 올린 순이 아님').catch(() => false),
      '로그아웃 뒤 캡처 정렬 기억(올린 순)이 지워짐');
  });
  await check('깨진 기억(칩으로 바뀐 저장소 값을 망가뜨림)은 버리고 기본값, 예외 없음', async () => {
    if (!changedKeys.length) throw new Error('칩을 바꿔도 localStorage가 바뀌지 않음 — 이 기기 저장소에 기억하지 않음');
    for (const broken of ['{"broken', 'zz-모르는-값']) {
      await open('#/home');
      await cdp.eval(`(()=>{for(const k of ${JSON.stringify(changedKeys)})localStorage.setItem(k,${JSON.stringify(broken)});return true})()`);
      const errors = report.console.length;
      await open('#/instruments');
      same(await state(`깨진 기억 ${broken}`), DEFAULTS, `깨진 기억(${broken})`);
      assert.deepEqual(report.console.slice(errors), [], `깨진 기억(${broken})에서 콘솔 오류·예외`);
    }
  });
  await check('저장소를 못 쓰면(예외) 기본값으로 열리고 칩을 바꿀 수 있다, 예외 없음', async () => {
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
      `(()=>{const bad=()=>{throw new DOMException('시험: 저장소 막힘','SecurityError')};try{for(const k of ['getItem','setItem','removeItem','key','clear'])Storage.prototype[k]=bad;}catch(e){}
        try{Object.defineProperty(window,'localStorage',{get:bad,configurable:true});}catch(e){}})();` });
    const errors = report.console.length;
    try {
      await open('#/instruments');
      same(await state('저장소 막힘'), DEFAULTS, '저장소 막힘');
      await choose({ size: '거래 수' });
      assert.equal((await state('저장소 막힘, 거래 수 고름')).size, '거래 수', '저장소가 막힌 때 크기 기준을 바꿀 수 없음');
      await snap('storage-blocked');
    } finally { await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
    assert.deepEqual(report.console.slice(errors), [], '저장소가 막힌 때 콘솔 오류·예외');
  });
  phase = 'done';
  await check('설정을 서버로 보내지 않음: 지도 단계 /api 요청은 모두 GET, 지도 조회 쿼리는 from·to·scope만, 설정 이름 쿼리 없음', async () => {
    const nonGet = report.requests.filter((r) => r.method !== 'GET');
    assert.deepEqual(nonGet, [], '지도 단계에 GET이 아닌 /api 요청');
    const keys = (u) => [...new URL(u, BASE).searchParams.keys()];
    const mapBad = report.requests.filter((r) => r.url.startsWith('/api/instruments/map')).filter((r) => keys(r.url).some((k) => !['from', 'to', 'scope'].includes(k)));
    assert.deepEqual(mapBad, [], '지도 조회에 from·to·scope 밖의 쿼리');
    const named = report.requests.filter((r) => keys(r.url).some((k) => /^(size|color|colour|view|metric|setting|pref)/i.test(k)));
    assert.deepEqual(named, [], '설정 이름으로 보이는 쿼리를 서버로 보냄');
    assert(report.requests.some((r) => r.url.startsWith('/api/instruments/map')), '판정 전제: 지도 조회 요청이 기록되지 않음');
    report.notes.push(`지도 단계 /api 요청 ${report.requests.length}건, 경로: ${[...new Set(report.requests.map((r) => r.url.split('?')[0]))].join(' ')}`);
  });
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
  console.log(JSON.stringify({ summary: report.summary, output, checks: report.checks, external: report.external, console: report.console,
    foreign_console: report.foreign_console.length, dialogs: report.dialogs, notes: report.notes }, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
