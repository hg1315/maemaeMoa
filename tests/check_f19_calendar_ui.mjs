// F19 달력 하나로 합치기 UI 점검(Claude 검증, 준비만 — 총괄 UI 슬롯에서 돈다). 기준: 계약 F19(main d659626) "달력"·"캡처 탭 '올린 순'".
// 0.12.1 달력 두 자리 날짜(총괄 지시, 계약 줄 없음): 10~말일 날짜 숫자가 칸 안에서 한 줄로 잘리지 않고 보이는지 본다.
// 구현 내부(클래스·변수·저장소 키)를 보지 않고 공개 DOM·접근성 이름·글자·이미지 주소·화면 위치·공개 주소(#/calendar?date=)만 본다.
// 실행: $env:MOA_TEST_ROOT='<후보 트리>'; $env:MOA_TEST_PYTHON='<python>'; node tests/check_f19_calendar_ui.mjs
//   tests/trade_side_server.py(후보 트리에 바이트코드 안 남김, 인식기 빈 글자)로 임시 MOA_DATA_DIR의 127.0.0.1:8772(MOA_F19_UI_PORT, 8771~8779) 서버와
//   헤드리스 Edge를 스스로 띄우고 끝나면 지운다. 결과는 TEMP moa-f19ui-results-*.
// 종목 지도 설정 기억(같은 0.13.0)은 tests/check_map_memory_ui.mjs에 따로 있다.
// 합성 자료: 계정 1, 직접 입력 거래 2건(수량·단가·금액·손익 모두 null — 화면에 금융 수치 없음), 지어낸 PNG 사진 6장(모두 오늘 올림,
//   기록 날짜는 metadata.dates로 지난달·두 달 전·없음). 오늘 올린 사진의 기록 날짜를 지난 날로 두어 "업로드일 기준"이 남아 있으면 드러나게 한다.
// 확인하지 않는 것: "저장된 예전 전환 상태 무시"(저장소 키가 공개되지 않음), 월 선택 시트(시트 모양이 공개되지 않음), 실제 휴대폰 터치.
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
assert(existsSync(LAUNCHER), 'tests/trade_side_server.py가 필요합니다.');
const PORT = Number(process.env.MOA_F19_UI_PORT || 8772);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python), 'Python(MOA_TEST_PYTHON)이 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

// ---- 날짜(서울) ----
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const [TY, TM] = today.split('-').map(Number);
const monthBack = (n) => { const d = new Date(Date.UTC(TY, TM - 1 - n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }; };
const P = monthBack(1), Q = monthBack(2), EMPTY = monthBack(4);        // 지난달(거래·사진), 두 달 전(사진만), 넉 달 전(빈 달)
const ymd = (mm, d) => `${mm.y}-${String(mm.m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const lastDay = (mm) => new Date(Date.UTC(mm.y, mm.m, 0)).getUTCDate();
const tag = randomBytes(2).toString('hex');
const TRADES = [
  { date: ymd(P, 12), instrument: `합성종목사${tag}`, side: 'buy' },       // 거래 + 사진 있는 날
  { date: ymd(P, 20), instrument: `합성종목아${tag}`, side: 'sell' },      // 거래만 있는 날
];
// 올린 순서대로(모두 오늘 올림). 기록 날짜는 올린 순서와 다르게 둔다.
const PHOTOS = [
  { name: `f19-a-${tag}.png`, dates: [ymd(P, 12)] },
  { name: `f19alpha-1-${tag}.png`, dates: [ymd(P, 15)] },
  { name: `f19-b-${tag}.png`, dates: [ymd(Q, 8)] },
  { name: `f19alpha-2-${tag}.png`, dates: [ymd(P, 15)] },
  { name: `f19-c-${tag}.png`, dates: [ymd(P, 25)] },
  { name: `f19-d-${tag}.png`, dates: [] },                             // 날짜 없음(달력에 안 나옴)
];
// 전환 단추 글자(정확히 같을 때만). 0.12.1 화면의 '거래 | 사진'·기록일/업로드일 전환을 잡는다. '사진 보기' 같은 다른 단추와 섞이지 않게 정확히 비교한다.
const TOGGLE_WORDS = ['거래', '사진', '기록일', '업로드일', '기록 날짜', '올린 날짜', '업로드 날짜', '기록일 기준', '업로드일 기준'];

const dataDir = mkdtempSync(join(tmpdir(), 'moa-f19ui-data-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-f19ui-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-f19ui-results-'));
const report = { spec: '계약 F19(main d659626) + 0.12.1 두 자리 날짜', base: BASE, root: ROOT, today, months: { P, Q, EMPTY }, checks: [], console: [],
  foreign_console: [], external: [], notes: [], output };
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
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 3 + 1) + 1 + x * 3;
    raw[o] = (x * 7 + seed) & 255; raw[o + 1] = (y * 5 + seed) & 255; raw[o + 2] = ((x + y) * 3 + seed * 11) & 255;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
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

let server, edge, cdp, serverExited = false, edgeExited = false;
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
  await pause(250);
}
async function width(w) { await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: w === 360 ? 740 : 844, deviceScaleFactor: 2, mobile: true }); }
async function open(hash) {
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?ts=${Date.now()}${hash}` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), `${hash} 로드 실패`);
  await pause(1200);
  await settle();
}
const api = (method, path, body) => cdp.eval(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ''}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);
async function upload(png, name, dates) {
  return cdp.eval(`(async()=>{const b=Uint8Array.from(atob(${JSON.stringify(png.toString('base64'))}),c=>c.charCodeAt(0));const f=new FormData();
    f.append('files',new Blob([b],{type:'image/png'}),${JSON.stringify(name)});f.append('metadata',JSON.stringify({dates:${JSON.stringify(dates)}}));
    const r=await fetch('/api/assets',{method:'POST',body:f});return {status:r.status,body:await r.json()};})()`);
}
async function overflow() { return cdp.eval('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-window.innerWidth'); }
async function unit(label) {
  await cdp.eval(`(()=>{const b=[...document.querySelectorAll('button,[role=tab],[role=radio]')].find(e=>(e.getAttribute('aria-label')||e.textContent||'').trim()===${JSON.stringify(label)}&&e.getBoundingClientRect().width>0&&!e.closest('[inert]'));if(!b)throw new Error('단추 ${label} 없음');b.click();return true})()`);
  await pause(600); await settle();
}

// ---- 페이지 안 함수(공개 DOM만) ----
// 기간 칸 이름은 "2026년 5월, 기록 있음"처럼 명칭 뒤에 쉼표다(check_calendar_zoom.mjs 바인딩 정정과 같음). 쉼표를 요구해야
// "2026년 11월 · 연도와 달 선택" 같은 머리 단추가 섞이지 않는다. 날짜 칸 이름은 "2026년 11월 30일 (월), 오늘, 거래 2건" 꼴(0.12.1 실행에서 확인).
// 초록: 칸 넓이의 40% 이상인 요소(칸 자신 포함)의 바탕이 초록(G가 R·B보다 4 넘게 큼, 투명도 0 초과 — check_calendar_zoom.mjs와 같은 기준).
// 넓이 조건은 작은 사진 점이 초록이어도 칸 음영으로 세지 않기 위해서다.
function calendarCells(kind) {
  const RE = { day: /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/, month: /^(?:(\d{4})년\s*)?(\d{1,2})월(?:$|,)/, year: /^(\d{4})년(?:$|,)/ }[kind];
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden],[aria-hidden="true"]'); };
  const nameOf = (e) => { const by = e.getAttribute('aria-labelledby'); const t = by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ') : '';
    return (e.getAttribute('aria-label') || t || e.textContent || '').replace(/\s+/g, ' ').trim(); };
  const rgb = (s) => { const m = /rgba?\(([^)]+)\)/.exec(s || ''); if (!m) return null; const p = m[1].split(',').map(Number); return p.length > 3 && !(p[3] > 0) ? null : p.slice(0, 3); };
  const bgOf = (cell) => { const cr = cell.getBoundingClientRect(); const big = cr.width * cr.height * 0.4; let found = null;
    for (const e of [cell, ...cell.querySelectorAll('*')]) { if (!vis(e)) continue; const r = e.getBoundingClientRect(); if (r.width * r.height < big) continue;
      const c = rgb(getComputedStyle(e).backgroundColor); if (!c) continue; if (c[1] > c[0] + 4 && c[1] > c[2] + 4) return c; found = found || c; } return found; };
  const out = [];
  for (const e of document.querySelectorAll('button,[role=gridcell],a,td')) {
    if (!vis(e)) continue;
    const name = nameOf(e); const m = name.match(RE); if (!m) continue;
    const r = e.getBoundingClientRect();
    const bg = bgOf(e);
    // 점: 글자 없는 12px 이하의 바탕색 있는 요소(또는 ::before/::after). 장식 점은 aria-hidden이기 쉬워 여기서는 aria-hidden을 화면 숨김으로 보지 않는다
    // (0.13.0 실행에서 확인: 점이 화면에 보이는데 aria-hidden 제외로 0개로 셌다).
    const shownDot = (d) => { const q = d.getBoundingClientRect(); return q.width > 0 && q.height > 0 && getComputedStyle(d).visibility !== 'hidden' && !d.closest('[inert],[hidden]'); };
    const pseudoDot = (d) => ['::before', '::after'].some((p) => { const s = getComputedStyle(d, p); const w = parseFloat(s.width), hh = parseFloat(s.height);
      return s.content && s.content !== 'none' && s.display !== 'none' && w > 0 && w <= 12 && hh > 0 && hh <= 12 && rgb(s.backgroundColor); });
    const dots = [...e.querySelectorAll('*')].filter((d) => { const q = d.getBoundingClientRect(); const s = getComputedStyle(d);
      return shownDot(d) && ((q.width <= 12 && q.height <= 12 && !(d.textContent || '').trim() && rgb(s.backgroundColor)) || pseudoDot(d)); }).length;
    // 날짜 숫자: 칸 안에서 글자가 그 날짜 숫자 하나인 요소, 그 글자의 줄 수와 칸 안에 있는지
    let digits = null;
    if (kind === 'day') {
      const num = String(Number(m[3]));
      const holder = [...e.querySelectorAll('*'), e].find((x) => [...x.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === num));
      if (holder) { const node = [...holder.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim() === num); const range = document.createRange(); range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter((q) => q.width > 0);
        digits = { lines: rects.length, inside: rects.every((q) => q.left >= r.left - 0.5 && q.right <= r.right + 0.5 && q.top >= r.top - 0.5 && q.bottom <= r.bottom + 0.5) }; }
    }
    out.push({ name, m: [...m].slice(1), text: (e.innerText || '').replace(/\s+/g, ' ').trim(), bg, dots, digits,
      pressed: e.matches('[aria-pressed="true"],[aria-selected="true"]') });
  }
  return out;
}
const green = (c) => !!c && c[1] > c[0] + 4 && c[1] > c[2] + 4;
function toggles(words) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest('[inert],[hidden]'); };
  return [...document.querySelectorAll('button,[role=tab],[role=radio],[role=switch],option,label,select')].filter(vis)
    .map((e) => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim()).filter((t) => words.includes(t));
}
function positions(arg) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest('[inert],[hidden]'); };
  const main = [...document.querySelectorAll('main')].find(vis) || document.body;
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  const nameTop = (t) => { const e = [...main.querySelectorAll('*')].find((x) => vis(x) && own(x).includes(t)); return e ? e.getBoundingClientRect().top + scrollY : null; };
  const imgTop = (id) => { const e = [...main.querySelectorAll('img')].find((i) => vis(i) && (i.currentSrc || i.src || '').includes(`/api/assets/${id}/`)); return e ? e.getBoundingClientRect().top + scrollY : null; };
  return { names: Object.fromEntries(arg.names.map((t) => [t, nameTop(t)])), imgs: Object.fromEntries(arg.ids.map((id) => [id, imgTop(id)])) };
}
function gridState() {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest('[inert],[hidden]'); };
  const main = [...document.querySelectorAll('main')].find(vis) || document.body;
  // 그리드 범위: 정렬 전환 단추('기록 날짜순'·'올린 순') 뒤(문서 순서)의 것만 본다. 앞쪽 다른 묶음(예: 모음 표지)의 그림이 섞이지 않게.
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  // 정렬 전환은 링크(aria-current)일 수도 있다(0.13.0 실행에서 확인: nav 안 a[aria-current="true"]).
  const toggle = [...main.querySelectorAll('button,a,[role=tab],[role=radio]')].filter(vis).find((e) => ['기록 날짜순', '올린 순'].includes((e.textContent || '').replace(/\s+/g, ' ').trim()));
  const after = (e) => !toggle || !!(toggle.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
  // 순서는 화면에서 읽는 순서(위→아래, 같은 줄은 왼쪽→오른쪽)로 본다. 그리드는 칸을 열에 나눠 넣어(벽돌식) 문서 순서가 열 순서다
  // (0.13.0 실행에서 확인). 합성 사진은 모두 같은 크기라 줄이 맞아 읽는 순서 = 넣은 순서다.
  const imgs = [...main.querySelectorAll('img')].filter(vis).filter(after)
    .map((i) => ({ id: (/\/api\/assets\/([^/]+)\/thumbnail/.exec(i.currentSrc || i.src || '') || [])[1], r: i.getBoundingClientRect() })).filter((x) => x.id)
    .sort((a, b) => (Math.abs(a.r.top - b.r.top) > 4 ? a.r.top - b.r.top : a.r.left - b.r.left));
  const order = [...new Set(imgs.map((x) => x.id))];
  // 월 구분선: 짧은 글자가 "YYYY년 M월"로 시작하는 것(올린 순은 "2026년 11월에 올림" 꼴). 달을 "YYYY-M"으로 돌려준다.
  const separators = [...main.querySelectorAll('*')].filter(vis).filter(after).map(own)
    .map((t) => (t.length <= 20 ? /^(\d{4})년\s*(\d{1,2})월(?:$|\s|에)/.exec(t) : null)).filter(Boolean).map((m) => `${Number(m[1])}-${Number(m[2])}`);
  const pressed = [...document.querySelectorAll('[aria-pressed="true"],[aria-selected="true"],[aria-checked="true"],[aria-current="true"],[aria-current="page"]')].filter(vis)
    .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim());
  return { order, separators, pressed, hash: location.hash };
}

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  // tests/trade_side_server.py: 후보 트리에 바이트코드를 남기지 않고, 인식기는 빈 글자(자동 거래 없음)
  const env = { ...process.env, MOA_TEST_ROOT: ROOT, MOA_DATA_DIR: dataDir, MOA_UI_PORT: String(PORT), MOA_UI_OCR_TEXT: '', MOA_OCR: 'off', PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of Object.keys(env)) if (name.startsWith('MOA_GITHUB') || name === 'MOA_APK_DIR') delete env[name];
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
  await width(390);
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    if (!request.url.startsWith(BASE) && !request.url.startsWith('data:') && !request.url.startsWith('blob:')) {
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
    if (!url.startsWith(BASE)) {        // 앱 출처 밖 스크립트(브라우저가 넣은 것 등)는 따로 남긴다(check_f18_update_ui.mjs와 같음)
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.slice(0, 160)).catch(() => '');
      report.foreign_console.push({ text: entry.text.slice(0, 120), url, source_head: head });
      return;
    }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 160)} ${url}`);
  });

  // ---- 합성 자료 ----
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  assert.equal((await api('POST', '/api/auth/setup', { username: `f19ui-${tag}`, password: randomBytes(12).toString('hex') })).status, 200, '합성 계정 실패');
  for (const t of TRADES) {
    const r = await api('POST', '/api/trades', { ...t, quantity: null, price: null, amount: null, realized_pnl: null, asset_id: null, note: '' });
    assert.equal(r.status, 200, `합성 거래 실패 ${JSON.stringify(r).slice(0, 160)}`);
  }
  for (const [i, p] of PHOTOS.entries()) {
    const r = await upload(syntheticPng(120, 220, 17 * i + 3), p.name, p.dates);
    assert.equal(r.status, 200, `합성 사진 실패 ${JSON.stringify(r).slice(0, 160)}`);
    p.id = r.body.items[0].id;
    assert.deepEqual(r.body.items[0].dates || [], p.dates, `시험 전제: ${p.name}의 기록 날짜`);
  }
  report.seed = { trades: TRADES.map((t) => t.date), photos: PHOTOS.map((p) => p.dates[0] || '없음'), numbers: '거래 수치 모두 null' };
  const byDay = (cells, d) => cells.find((c) => Number(c.m[0]) === P.y && Number(c.m[1]) === P.m && Number(c.m[2]) === d);

  for (const w of [390, 360]) {
    await width(w);
    await check(`${w}px 일 보기: 전환 없음, 거래 칸 'N건'·사진만 칸 점과 '사진 N장', 기록 칸 초록, 오늘(올린 날) 칸은 비어 있음`, async () => {
      await open(`#/calendar?date=${ymd(P, 12)}`);
      if ((await cdp.call(calendarCells, 'day')).length === 0) await unit('일');
      const cells = await until(async () => { const c = await cdp.call(calendarCells, 'day'); return byDay(c, 12) ? c : null; }, '지난달 날짜 칸이 없음');
      assert.deepEqual(await cdp.call(toggles, TOGGLE_WORDS), [], '거래/사진·기록일/업로드일 전환이 남아 있음');
      const d12 = byDay(cells, 12), d20 = byDay(cells, 20), d15 = byDay(cells, 15), d25 = byDay(cells, 25), d5 = byDay(cells, 5);
      report.notes.push(`${w}px 칸: ${JSON.stringify({ d12, d15, d20, d5 })}`);
      assert(/1\s*건/.test(d12.text), `거래 있는 날(12일)에 거래 수가 없음: ${d12.text}`);
      assert(/1\s*건/.test(d20.text), `거래 있는 날(20일)에 거래 수가 없음: ${d20.text}`);
      assert(!/건/.test(d15.text) && d15.dots >= 1, `사진만 있는 날(15일)에 점이 없거나 거래 수가 보임: ${JSON.stringify(d15)}`);
      assert(/사진\s*2\s*장/.test(d15.name), `사진만 있는 날(15일) 접근성 이름에 '사진 2장'이 없음: ${d15.name}`);
      assert(/사진\s*1\s*장/.test(d25.name), `사진만 있는 날(25일) 접근성 이름에 '사진 1장'이 없음: ${d25.name}`);
      for (const [label, c] of [['12일', d12], ['15일', d15], ['20일', d20], ['25일', d25]]) assert(green(c.bg), `기록 있는 ${label} 칸이 초록이 아님 ${JSON.stringify(c.bg)}`);
      assert(!green(d5.bg) && d5.dots === 0 && !/건/.test(d5.text), `빈 날(5일)이 초록이거나 표시가 있음 ${JSON.stringify(d5)}`);
      assert((await overflow()) <= 0, `${w}px 가로 넘침`);
      await snap(`day-${w}`);
      await open(`#/calendar?date=${today}`);
      const now = await cdp.call(calendarCells, 'day');
      const t = now.find((c) => `${c.m[0]}-${String(c.m[1]).padStart(2, '0')}-${String(c.m[2]).padStart(2, '0')}` === today);
      assert(t, '오늘 칸이 없음');
      assert(!/사진/.test(t.name) && t.dots === 0 && !green(t.bg), `오늘(사진을 올린 날, 기록 없음)에 사진 표시·초록 — 업로드일 기준이 남음: ${JSON.stringify(t)}`);
    });
    await check(`${w}px 두 자리 날짜(0.12.1): 10~말일 숫자가 칸 안에서 한 줄`, async () => {
      await open(`#/calendar?date=${ymd(P, 12)}`);
      const cells = (await cdp.call(calendarCells, 'day')).filter((c) => Number(c.m[1]) === P.m && Number(c.m[2]) >= 10);
      assert.equal(cells.length, lastDay(P) - 9, `10~${lastDay(P)}일 칸 수`);
      const bad = cells.filter((c) => !c.digits || c.digits.lines !== 1 || !c.digits.inside).map((c) => `${c.m[2]}일 ${JSON.stringify(c.digits)}`);
      assert.deepEqual(bad, [], '두 자리 날짜가 두 줄로 나뉘거나 칸 밖으로 나감');
    });
  }

  await check('날을 고르면 그날 거래(위)와 그날 사진(아래, 기록일 기준), 다른 날 사진은 없음', async () => {
    await width(390);
    await open(`#/calendar?date=${ymd(P, 12)}`);
    const pos = await until(async () => { const v = await cdp.call(positions, { names: [TRADES[0].instrument], ids: PHOTOS.map((p) => p.id) });
      return v.names[TRADES[0].instrument] !== null && v.imgs[PHOTOS[0].id] !== null ? v : null; }, '12일의 거래·사진이 함께 보이지 않음');
    report.notes.push(`12일 위치: ${JSON.stringify(pos)}`);
    assert(pos.names[TRADES[0].instrument] < pos.imgs[PHOTOS[0].id], '거래가 사진 위에 있지 않음');
    for (const p of PHOTOS.slice(1)) assert.equal(pos.imgs[p.id], null, `다른 날(${p.dates[0] || '날짜 없음'}) 사진이 12일에 보임`);
    await snap('day-12-selected');
  });
  await check('사진만 있는 날을 고르면 그날 사진 둘, 거래는 없음(짧은 빈 안내)', async () => {
    await open(`#/calendar?date=${ymd(P, 15)}`);
    const ids = [PHOTOS[1].id, PHOTOS[3].id];
    const pos = await until(async () => { const v = await cdp.call(positions, { names: TRADES.map((t) => t.instrument), ids }); return ids.every((id) => v.imgs[id] !== null) ? v : null; },
      '15일 사진 둘이 보이지 않음');
    for (const t of TRADES) assert.equal(pos.names[t.instrument], null, `15일에 다른 날 거래(${t.instrument})가 보임`);
  });
  for (const query of ['view=photos', 'basis=upload', 'view=photos&basis=upload']) {
    await check(`예전 주소 ${query}: 무시하고 같은 날짜로 열림(거래·사진 함께, 기록일 기준)`, async () => {
      await open(`#/calendar?date=${ymd(P, 12)}&${query}`);
      const pos = await until(async () => { const v = await cdp.call(positions, { names: [TRADES[0].instrument], ids: PHOTOS.map((p) => p.id) });
        return v.names[TRADES[0].instrument] !== null && v.imgs[PHOTOS[0].id] !== null ? v : null; }, `${query}: 12일의 거래·사진이 함께 보이지 않음`);
      for (const p of PHOTOS.slice(1)) assert.equal(pos.imgs[p.id], null, `${query}: 업로드일 기준처럼 다른 사진이 보임`);
      const sel = (await cdp.call(calendarCells, 'day')).filter((c) => c.pressed).map((c) => c.m.join('-'));
      assert.deepEqual(sel, [`${P.y}-${P.m}-12`], `${query}: 고른 날짜가 12일이 아님 ${JSON.stringify(sel)}`);
      assert.deepEqual(await cdp.call(toggles, TOGGLE_WORDS), [], `${query}: 전환이 다시 보임`);
    });
  }
  for (const w of [390, 360]) {
    await check(`${w}px 월·년 보기: 초록은 거래 또는 사진(기록일)이 있는 기간만, 전환 없음, 넘침 없음`, async () => {
      await width(w);
      await open(`#/calendar?date=${ymd(P, 12)}`);
      await unit('월');
      const months = await until(async () => { const c = await cdp.call(calendarCells, 'month'); return c.length >= 3 ? c : null; }, '월 칸이 없음');
      const mcell = (mm) => months.find((c) => Number(c.m[1]) === mm.m && (!c.m[0] || Number(c.m[0]) === mm.y));
      assert.deepEqual(await cdp.call(toggles, TOGGLE_WORDS), [], '월 보기에 전환이 남아 있음');
      assert(green(mcell(P)?.bg), `거래·사진 있는 달(${P.y}-${P.m})이 초록이 아님`);
      if (Q.y === P.y) assert(green(mcell(Q)?.bg), `사진(기록일)만 있는 달(${Q.y}-${Q.m})이 초록이 아님`);
      if (EMPTY.y === P.y) assert(mcell(EMPTY) && !green(mcell(EMPTY).bg), `빈 달(${EMPTY.y}-${EMPTY.m})이 초록`);
      if (TY === P.y) assert(mcell({ y: TY, m: TM }) && !green(mcell({ y: TY, m: TM }).bg), '사진을 올리기만 한 이번 달이 초록 — 업로드일 기준이 남음');
      assert((await overflow()) <= 0, `${w}px 월 보기 가로 넘침`);
      await snap(`month-${w}`);
      await unit('년');
      const years = await until(async () => { const c = await cdp.call(calendarCells, 'year'); return c.length >= 3 ? c : null; }, '년 칸이 없음');
      assert(green(years.find((c) => Number(c.m[0]) === P.y)?.bg), `기록 있는 해(${P.y})가 초록이 아님`);
      const emptyYear = years.find((c) => ![P.y, Q.y, TY].includes(Number(c.m[0])));
      assert(emptyYear && !green(emptyYear.bg), `빈 해(${emptyYear?.m[0]})가 초록`);
      assert.deepEqual(await cdp.call(toggles, TOGGLE_WORDS), [], '년 보기에 전환이 남아 있음');
      assert((await overflow()) <= 0, `${w}px 년 보기 가로 넘침`);
      await snap(`year-${w}`);
    });
  }

  // ---- 캡처 탭 '올린 순' ----
  const apiOrder = async (q) => (await api('GET', `/api/assets?limit=100${q}`)).body.items.map((a) => a.id);
  const sortButton = (label) => cdp.eval(`(()=>{const b=[...document.querySelectorAll('button,[role=tab],[role=radio],a')].find(e=>(e.textContent||'').replace(/\\s+/g,' ').trim()===${JSON.stringify(label)}&&e.getBoundingClientRect().width>0&&!e.closest('[inert]'));if(!b)throw new Error('정렬 단추 ${label} 없음');b.click();return true})()`);
  const grid = (label, ready) => until(async () => { const g = await cdp.call(gridState); return g.order.length >= PHOTOS.length && (!ready || ready(g)) ? g : null; }, label);
  const P_KEY = `${P.y}-${P.m}`, NOW_KEY = `${TY}-${TM}`;
  let uploadHash = null;
  for (const w of [390, 360]) {
    await check(`${w}px 캡처 탭: '기록 날짜순 | 올린 순'(기본 기록 날짜순), 각 정렬이 API 정렬과 같고 월 구분선은 그 기준, 넘침 없음`, async () => {
      await width(w);
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'local_storage' });     // 기억 없이 시작(기본값 확인)
      await open('#/captures');
      const record = await grid('캡처 그리드가 보이지 않음');
      assert(record.pressed.includes('기록 날짜순') && !record.pressed.includes('올린 순'), `기본 정렬이 기록 날짜순이 아님: ${JSON.stringify(record.pressed)}`);
      const recordApi = (await apiOrder('')).filter((id) => record.order.includes(id));
      assert.deepEqual(record.order.filter((id) => recordApi.includes(id)), recordApi, '기록 날짜순 그리드가 GET /api/assets 정렬과 다름');
      assert(record.separators.includes(P_KEY), `기록 날짜순 구분선에 지난달(${P_KEY})이 없음: ${JSON.stringify(record.separators)}`);
      assert(!record.separators.includes(NOW_KEY), `기록 날짜순인데 올린 달(${NOW_KEY}) 구분선이 있음: ${JSON.stringify(record.separators)}`);
      const before = record.hash;
      await sortButton('올린 순');
      const up = await grid('올린 순 그리드가 보이지 않음', (g) => g.pressed.includes('올린 순'));
      const uploadApi = (await apiOrder('&date_basis=upload')).filter((id) => up.order.includes(id));
      assert.deepEqual(up.order.filter((id) => uploadApi.includes(id)), uploadApi, '올린 순 그리드가 GET /api/assets?date_basis=upload 정렬과 다름');
      assert.deepEqual([...new Set(up.separators)], [NOW_KEY], `올린 순 구분선이 올린 달(${NOW_KEY}) 하나가 아님: ${JSON.stringify(up.separators)}`);
      assert(up.hash !== before, `고른 정렬이 주소에 반영되지 않음(${up.hash})`);
      uploadHash = up.hash;
      assert((await overflow()) <= 0, `${w}px 캡처 탭 가로 넘침`);
      await snap(`captures-upload-${w}`);
    });
  }
  await check("캡처 탭 정렬: 새로 고침·뒤로 가기·다시 열기(주소 없이)에도 '올린 순' 유지", async () => {
    await width(390);
    await open(uploadHash || '#/captures');
    assert((await grid('새로 고침 뒤 그리드 없음')).pressed.includes('올린 순'), '주소로 연 새로 고침 뒤 올린 순이 아님');
    await cdp.eval(`location.hash='#/home'`); await pause(800); await settle();
    await cdp.eval('history.back()'); await pause(1200); await settle();
    assert((await grid('뒤로 가기 뒤 그리드 없음')).pressed.includes('올린 순'), '뒤로 가기 뒤 올린 순이 아님');
    await open('#/captures');
    assert((await grid('다시 연 그리드 없음')).pressed.includes('올린 순'), '주소 없이 다시 열었을 때 기억한 올린 순이 아님');
  });
  await check('캡처 탭: 검색과 함께 쓴 올린 순(파일 이름 검색 결과도 올린 순)', async () => {
    await open('#/captures');
    if (!(await cdp.call(gridState)).pressed.includes('올린 순')) await sortButton('올린 순');
    const typed = await cdp.eval(`(()=>{const i=[...document.querySelectorAll('input')].find(e=>(e.type==='search'||/검색/.test(e.placeholder||e.getAttribute('aria-label')||''))&&e.getBoundingClientRect().width>0);
      if(!i)return false;i.focus();i.value='f19alpha';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      i.form&&i.form.requestSubmit&&i.form.requestSubmit();return true})()`);
    assert(typed, '캡처 탭 검색 칸을 찾지 못함');
    const want = [PHOTOS[3].id, PHOTOS[1].id];       // 올린 순(나중에 올린 것 먼저)
    const g = await until(async () => { const v = await cdp.call(gridState); return v.order.length === 2 ? v : null; }, '검색 결과가 두 장이 아님', 10000);
    assert.deepEqual(g.order, want, '검색 결과가 올린 순이 아님');
    assert(g.pressed.includes('올린 순'), '검색하면서 올린 순이 풀림');
  });
  await check('캡처 탭: 저장소가 막혀도 기본(기록 날짜순)으로 열리고 올린 순을 고를 수 있다(예외 없음)', async () => {
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source:
      `(()=>{const bad=()=>{throw new DOMException('시험: 저장소 막힘','SecurityError')};try{for(const k of ['getItem','setItem','removeItem'])Storage.prototype[k]=bad;}catch(e){}
        try{Object.defineProperty(window,'localStorage',{get:bad,configurable:true});}catch(e){}})();` });
    const errors = report.console.length;
    try {
      await open('#/captures');
      const g = await grid('저장소가 막힌 때 그리드 없음');
      assert(g.pressed.includes('기록 날짜순'), `저장소가 막힌 때 기본 정렬이 아님 ${JSON.stringify(g.pressed)}`);
      await sortButton('올린 순');
      await grid('저장소가 막힌 때 올린 순이 안 됨', (v) => v.pressed.includes('올린 순'));
    } finally { await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
    assert.deepEqual(report.console.slice(errors), [], '저장소가 막힌 때 콘솔 오류·예외');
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
  console.log(JSON.stringify(report, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
