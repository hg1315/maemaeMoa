// 거래 줄 매수/매도·썸네일 UI 점검(Claude 검증). 기준: 계약 285~286행(main 5685b1d, 사용자 결정 2026-11-30, 앱 제보 1)
//   "모든 거래 줄은 맨 앞에 매수/매도를 보인다. 자동 인식이든 직접 입력이든, 근거 캡처가 있든 없든 같다. 캡처가 있으면 썸네일도 함께 보인다."
//   "최근 거래: 근거 캡처 썸네일과 함께. 썸네일을 누르면 사진 상세"
// 구현 내부(클래스·변수·전용 CSS)를 보지 않고 공개 DOM·글자·이미지 주소(/api/assets/{id}/thumbnail)·화면 위치만 본다.
// 실행(총괄 UI 슬롯 배정 뒤에만): node tests/check_trade_side.mjs
//   이 스크립트가 임시 MOA_DATA_DIR로 127.0.0.1:8772(MOA_TRADE_SIDE_PORT, 8771~8779만) 시험 서버와 헤드리스 Edge를 직접 띄우고,
//   끝나면 서버·Edge·임시 자료·프로필을 지운다. 결과(report.json·PNG)는 TEMP moa-tside-results-* 에 남긴다.
// 합성 자료: 계정 1, 지어낸 PNG 캡처 1장, 직접 입력 거래 2건(캡처 연결 매수 1, 캡처 없는 매도 1). 수량·단가·금액·실현손익은 모두 null이라
//   화면에 금융 수치가 나오지 않는다(가짜 금융 수치 금지 규칙). 실제 캡처·계정·8765·8780은 쓰지 않는다.
// 확인하지 않는 것: 자동 인식(source auto) 거래 줄(MOA_OCR=off라 만들 수 없음), 실제 휴대폰 터치·화면 읽기 프로그램.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

// 앱 트리: 기본은 이 스크립트가 든 저장소. MOA_TEST_ROOT로 다른 체크아웃(예: 통합 후보)의 앱을 띄울 수 있다(읽기만, 바꾸지 않음).
const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const PORT = Number(process.env.MOA_TRADE_SIDE_PORT || 8772);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const WIDTH = 390, HEIGHT = 844;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python), '가상환경 Python이 필요합니다(MOA_TEST_PYTHON으로 바꿀 수 있음).');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

const tag = randomBytes(2).toString('hex');
const BUY = { instrument: `합성종목가${tag}`, side: 'buy', word: '매수' };     // 캡처 연결
const SELL = { instrument: `합성종목나${tag}`, side: 'sell', word: '매도' };   // 캡처 없음
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());   // YYYY-MM-DD(서울)
const [Y, M, D] = today.split('-').map(Number);

const dataDir = mkdtempSync(join(tmpdir(), 'moa-tside-data-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-tside-edge-'));
const output = mkdtempSync(join(tmpdir(), 'moa-tside-results-'));
const report = { spec: '계약 285~286행(main 5685b1d)', base: BASE, root: ROOT, width: WIDTH, date: today, checks: [], console: [], notes: [], output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 9000) {
  const end = performance.now() + timeout;
  let last;
  while (performance.now() < end) { try { last = await action(); if (last) return last; } catch { /* 재시도 */ } await pause(100); }
  throw new Error(message);
}
async function portOpen() { try { await fetch(`${BASE}/api/auth/status`); return true; } catch { return false; } }

// ---- 지어낸 PNG(외부 라이브러리 없이) ----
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
    raw[o] = (x * 7 + seed) & 255; raw[o + 1] = (y * 5) & 255; raw[o + 2] = ((x + y) * 3 + seed * 11) & 255;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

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
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error(`CDP 시간 초과: ${method}`)); }, 15000);
      this.pending.set(id, { resolve: ok, reject: fail, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`페이지 평가 실패: ${r.exceptionDetails.exception?.description?.slice(0, 160) || r.exceptionDetails.text}`);
    return r.result.value;
  }
  // 페이지 함수에 줄 살피기 함수를 함수 글자로 함께 넘긴다(페이지 안 eval을 쓰지 않는다: 앱 CSP).
  call(fn, arg) { return this.eval(`(${fn.toString()})(${JSON.stringify(arg)}, ${describeRow.toString()})`); }
}

let server, edge, cdp, serverExited = false, edgeExited = false, collectConsole = false;

// ---- 페이지 안에서 도는 함수(공개 DOM만 본다) ----
// "보인다"는 눈에 보이는지로 판정한다(크기·visibility·hidden·inert). aria-hidden은 보조기기 노출이지 화면 표시가 아니라서 보지 않는다
// (1회차 오판: 후보 web/trades.js:165의 매수/매도 동그라미가 aria-hidden이라 둘째 줄 '매수 수량'을 표지로 잡았다).
// 줄 하나를 살핀다: 글자가 매수/매도로 시작하는지, 줄에서 가장 왼쪽의 매수/매도 글자보다 완전히 왼쪽에 다른 글자가 없는지,
// 근거 캡처 썸네일이 보이고 읽혔는지.
function describeRow(row, word, assetId) {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  const text = (row.innerText || '').replace(/\s+/g, ' ').trim();
  const nodes = [row, ...row.querySelectorAll('*')].filter(vis);
  const label = nodes.filter((e) => own(e).startsWith(word))
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0] || null;
  const lr = label && label.getBoundingClientRect();
  const leftOf = label ? nodes.filter((e) => own(e) && e !== label && !label.contains(e) && !e.contains(label))
    .filter((e) => e.getBoundingClientRect().right <= lr.left + 1).map(own) : null;
  const thumbs = [...row.querySelectorAll('img')].filter((i) => vis(i) && (i.currentSrc || i.src || '').includes(`/api/assets/${assetId}/thumbnail`));
  const t = thumbs[0];
  const tr = t && t.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  return {
    text: text.slice(0, 140), startsWithSide: text.startsWith(word), labelVisible: !!label, leftOf,
    label: label ? { text: own(label).slice(0, 20), left: Math.round(lr.left), ariaHidden: !!label.closest('[aria-hidden="true"]') } : null,
    thumbs: thumbs.length, thumbLoaded: !!(t && t.complete && t.naturalWidth > 0),
    thumbInRowHeight: !!(t && tr.bottom > rr.top && tr.top < rr.bottom),
    thumbBeforeLabel: t && lr ? tr.right <= lr.left + 1 : null,
    row: { tag: row.tagName.toLowerCase(), role: row.getAttribute('role'), top: Math.round(rr.top), height: Math.round(rr.height) },
  };
}

// 두 거래(종목 이름이 다름)가 같은 목록에 있을 때: 두 이름의 가장 가까운 공통 조상 바로 아래 자식이 각 줄이다.
function inspectPair({ heading, items, assetId }, describeRow) {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  // 보이는 main만 구역으로 쓴다. 문서의 첫 main은 로그인 화면(hidden)일 수 있다(후보 19fc746 index.html:32, 1회차 오판).
  let scope = [...document.querySelectorAll('main')].find((m) => vis(m)) || document.body;
  if (heading) {
    const h = [...document.querySelectorAll('body *')].find((e) => vis(e) && own(e).startsWith(heading) && own(e).length <= heading.length + 8);
    if (!h) return { error: `"${heading}" 제목을 찾지 못함` };
    let s = h.parentElement;
    while (s && !items.every((it) => (s.innerText || '').includes(it.instrument))) s = s.parentElement;
    if (!s) return { error: `"${heading}" 구역에 두 거래가 없음` };
    scope = s;
  }
  const names = items.map((it) => [...scope.querySelectorAll('*')].find((e) => vis(e) && own(e).includes(it.instrument)));
  if (names.some((e) => !e)) return { error: `종목 이름이 보이지 않음: ${items.filter((_, i) => !names[i]).map((it) => it.instrument).join(', ')}` };
  const chain = (e) => { const out = []; for (let x = e; x; x = x.parentElement) out.push(x); return out; };
  const other = new Set(chain(names[1]));
  const lca = chain(names[0]).find((x) => other.has(x));
  const rowOf = (e) => { let x = e; while (x.parentElement !== lca) x = x.parentElement; return x; };
  return { rows: items.map((it, i) => { const row = rowOf(names[i]); row.scrollIntoView({ block: 'center' }); return describeRow(row, it.word, assetId); }) };
}

// 근거 캡처 썸네일 이미지에서 줄을 찾는다(줄에 종목 이름이 없을 수 있는 종목 화면용): 썸네일을 품은 가장 가까운 글자 있는 조상.
function inspectByThumbnail({ word, assetId }, describeRow) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const imgs = [...document.querySelectorAll('img')].filter((i) => vis(i) && (i.currentSrc || i.src || '').includes(`/api/assets/${assetId}/thumbnail`));
  if (!imgs.length) return { error: '근거 캡처 썸네일이 보이지 않음' };
  const rows = imgs.map((img) => { let x = img.parentElement; while (x && !(x.innerText || '').trim()) x = x.parentElement; return x; }).filter(Boolean);
  // 거래 줄로 보이는 것(매수·매도 글자가 있는 줄)을 먼저, 없으면 첫 줄을 그대로 본다(그 경우 실패로 드러난다).
  const row = rows.find((r) => /매수|매도/.test(r.innerText)) || rows[0];
  row.scrollIntoView({ block: 'center' });
  return { rows: [describeRow(row, word, assetId)], candidates: rows.length };
}

// 종목 이름이 든 줄 하나(사진 상세용): 이름에서 위로 올라가며 누를 수 있는 줄(button·a·role) 또는 목록 항목.
function inspectByName({ instrument, word, assetId }, describeRow) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  const names = [...document.querySelectorAll('body *')].filter((e) => vis(e) && own(e).includes(instrument));
  if (!names.length) return { error: `종목 이름 ${instrument}이 보이지 않음` };
  const rows = names.map((n) => n.closest('button,a,[role=button],[role=link],li,[role=listitem],tr') || n.parentElement);
  // 거래 줄로 보이는 것(매수·매도 글자가 있는 줄)을 먼저, 없으면 첫 줄(그 경우 실패로 드러난다).
  const row = rows.find((r) => /매수|매도/.test(r.innerText)) || rows[0];
  row.scrollIntoView({ block: 'center' });
  return { rows: [describeRow(row, word, assetId)], candidates: rows.length };
}

// 화면 전환·조회가 끝날 때까지(끝이 있는 애니메이션·전환이 모두 멈춤). 1회차에서 사진 상세가 홈 위로 흐려지는 중에 살펴
// 아직 보이던 홈의 줄을 잡았다(capture-detail.png).
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`),
    '화면 전환이 끝나지 않음', 8000);
  await pause(150);
}
async function snap(name) {
  try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ }
}
async function check(name, fn) {
  const t = performance.now();
  try { await fn(); report.checks.push({ name, result: '통과', ms: Math.round(performance.now() - t) }); }
  catch (e) { report.checks.push({ name, result: '실패', reason: e.message }); await snap(`fail-${report.checks.length}`); }
}
async function open(hash) {
  const origin = await cdp.eval('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${BASE}/?ts=${Date.now()}${hash}` });
  await until(async () => (await cdp.eval('performance.timeOrigin')) !== origin && (await cdp.eval(`document.readyState==='complete'`)), `${hash} 로드 실패`);
  await pause(300);
  await settle();
}
async function clickAt(expression, what) {
  const p = await until(() => cdp.eval(`(()=>{const e=(${expression});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`), `${what}을(를) 찾지 못함`);
  await pause(150);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: p.x, y: p.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: p.x, y: p.y });
  await settle();
}
const visibleText = (text) => `[...document.querySelectorAll('body *')].some(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[inert],[hidden]')&&[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.includes(${JSON.stringify(text)}))})`;

// 줄 검사 공통: 매수/매도가 맨 앞, 썸네일(캡처 연결 줄), 390px 넘침 없음
function assertRow(info, item, { thumb, label }) {
  assert(info.startsWithSide, `${label}: 줄 글자가 "${item.word}"로 시작하지 않음 — "${info.text}"`);
  assert(info.labelVisible, `${label}: "${item.word}" 글자가 보이지 않음`);
  assert.deepEqual(info.leftOf, [], `${label}: 가장 왼쪽 "${item.word}" 글자보다 왼쪽에 다른 글자가 있음 ${JSON.stringify(info.leftOf)}`);
  if (thumb) {
    assert(info.thumbs >= 1, `${label}: 근거 캡처 썸네일이 줄에 없음 — "${info.text}"`);
    assert(info.thumbLoaded, `${label}: 썸네일 이미지가 읽히지 않음`);
    assert(info.thumbInRowHeight, `${label}: 썸네일이 줄 높이 밖에 있음`);
    report.notes.push(`${label}: 썸네일이 매수/매도 글자보다 ${info.thumbBeforeLabel ? '왼쪽' : '오른쪽·아래'}(계약은 위치를 정하지 않음, 참고)`);
  }
}
async function inspectPairUntil(arg, label) {
  let last;
  try {
    return await until(async () => {
      last = await cdp.call(inspectPair, arg);
      return !last.error && last.rows[0].thumbs >= 1 && last.rows[0].thumbLoaded ? last : null;
    }, label, 8000);
  } catch {
    if (!last) throw new Error(`${label}: 페이지를 살피지 못함`);
    if (last.error) throw new Error(`${label}: ${last.error}`);
    return last;
  }
}
async function overflow() { return cdp.eval('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-window.innerWidth'); }

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  const env = { ...process.env, MOA_DATA_DIR: dataDir, MOA_OCR: 'off' };
  for (const name of Object.keys(env)) if (name.startsWith('MOA_GITHUB')) delete env[name];     // 외부 연동 없이
  server = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORT)],
    { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
  server.on('exit', () => { serverExited = true; });
  await until(portOpen, '시험 서버 시작 실패', 30000);

  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  edge.on('exit', () => { edgeExited = true; });
  const cdpPort = await until(() => { const f = join(profile, 'DevToolsActivePort'); return existsSync(f) && Number(readFileSync(f, 'utf8').split('\n')[0]); }, 'Edge CDP 포트 없음', 15000);
  const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  cdp = new CDP(ws);
  for (const d of ['Page', 'Runtime', 'Network', 'Log']) await cdp.send(`${d}.enable`);
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: true });
  // 이 서버 밖으로 나가는 요청은 막고 센다(0이어야 한다).
  report.foreign_requests = [];
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    if (request.url.startsWith(BASE) || request.url.startsWith('data:') || request.url.startsWith('blob:')) cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
    else { report.foreign_requests.push(request.url.slice(0, 120)); cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); }
  });
  cdp.on('Runtime.exceptionThrown', (p) => collectConsole && report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => collectConsole && ['error', 'assert'].includes(p.type) && report.console.push(`console.${p.type}: ${String(p.args?.[0]?.value ?? p.args?.[0]?.description ?? '').slice(0, 160)}`));
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (!collectConsole || entry.level !== 'error') return;
    if (/manifest|icon/i.test(entry.text)) { report.notes.push(`제외한 콘솔(manifest·아이콘): ${entry.text.slice(0, 100)}`); return; }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 140)}`);
  });

  // ---- 합성 자료: 계정(무작위 비밀번호, 기록 안 함), 캡처 1장, 직접 입력 거래 2건(숫자 모두 null) ----
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  const account = { username: `tside-${tag}`, password: randomBytes(12).toString('hex') };
  assert.equal(await cdp.eval(`fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(account)})}).then(r=>r.status)`), 200, '합성 계정 만들기 실패');
  const png = syntheticPng(90, 180, randomBytes(1)[0]).toString('base64');
  const uploaded = await cdp.eval(`(async()=>{const b=Uint8Array.from(atob(${JSON.stringify(png)}),c=>c.charCodeAt(0));const f=new FormData();
    f.append('files',new Blob([b],{type:'image/png'}),'synthetic-capture.png');const r=await fetch('/api/assets',{method:'POST',body:f});return {status:r.status,body:await r.json()};})()`);
  assert.equal(uploaded.status, 200, `합성 캡처 올리기 실패 ${JSON.stringify(uploaded).slice(0, 200)}`);
  const assetId = uploaded.body.items[0].id;
  const trades = {};
  for (const [key, item, asset] of [['buy', BUY, assetId], ['sell', SELL, null]]) {
    const body = { date: today, instrument: item.instrument, side: item.side, quantity: null, price: null, amount: null, realized_pnl: null, asset_id: asset, note: '' };
    const r = await cdp.eval(`fetch('/api/trades',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(async r=>({status:r.status,body:await r.json()}))`);
    assert.equal(r.status, 200, `합성 거래 만들기 실패 ${JSON.stringify(r).slice(0, 200)}`);
    assert.equal(r.body.source, 'manual', '시험 전제: 직접 입력 거래');
    trades[key] = r.body;
  }
  report.seed = { asset: 1, trades: 2, numbers: 'quantity·price·amount·realized_pnl 모두 null' };
  collectConsole = true;
  const pair = { items: [BUY, SELL], assetId };
  const thumbSrc = `/api/assets/${assetId}/thumbnail`;

  await check('홈 최근 거래: 캡처 연결 직접 입력 줄은 맨 앞 매수 + 썸네일, 캡처 없는 줄은 맨 앞 매도', async () => {
    await open('#/home');
    await until(() => cdp.eval(visibleText(BUY.instrument)), '홈에 합성 거래가 보이지 않음');
    const info = await inspectPairUntil({ ...pair, heading: '최근 거래' }, '홈 최근 거래');
    report.notes.push(`홈 줄: ${JSON.stringify(info.rows)}`);
    assertRow(info.rows[0], BUY, { thumb: true, label: '홈 매수 줄' });
    assertRow(info.rows[1], SELL, { thumb: false, label: '홈 매도 줄' });
    assert.equal(info.rows[1].thumbs, 0, '캡처 없는 줄에 이 캡처의 썸네일이 있음');
    assert((await overflow()) <= 0, '390px 가로 넘침');
    await snap('home-recent');
  });

  await check('홈 최근 거래: 썸네일을 누르면 사진 상세, 상세의 거래 줄도 맨 앞 매수', async () => {
    await open('#/home');
    await until(() => cdp.eval(visibleText(BUY.instrument)), '홈에 합성 거래가 보이지 않음');
    const before = await cdp.eval('location.hash');
    // '최근 거래' 제목을 품고 이 캡처 썸네일을 품은 가장 가까운 구역 안의 썸네일을 누른다(다른 구역의 같은 캡처가 아니게).
    await clickAt(`(()=>{const own=e=>[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim();
      const h=[...document.querySelectorAll('body *')].find(e=>own(e).startsWith('최근 거래')&&own(e).length<=13&&e.getBoundingClientRect().width>0);
      const hit=s=>[...s.querySelectorAll('img')].find(i=>(i.currentSrc||i.src||'').includes(${JSON.stringify(thumbSrc)})&&i.getBoundingClientRect().width>0);
      for(let s=h&&h.parentElement;s;s=s.parentElement){const i=hit(s);if(i)return i;}return null;})()`, '최근 거래 썸네일');
    await until(async () => (await cdp.eval('location.hash')) !== before, '썸네일을 눌러도 화면이 바뀌지 않음');
    await settle();                          // 사진 상세가 다 나타나고 홈이 가려진 뒤에 본다
    report.notes.push(`썸네일 누른 뒤 주소: ${await cdp.eval('location.hash')}`);
    await until(() => cdp.eval(`${visibleText(BUY.instrument)}`), '사진 상세에 연결된 거래가 보이지 않음');
    const info = await cdp.call(inspectByName, { instrument: BUY.instrument, word: BUY.word, assetId });
    assert(!info.error, info.error);
    report.notes.push(`사진 상세 줄(썸네일은 상세의 캡처 그림 자체라 보지 않음): ${JSON.stringify(info.rows)}`);
    assertRow(info.rows[0], BUY, { thumb: false, label: '사진 상세 매수 줄' });
    await snap('capture-detail');
  });

  await check('거래 내역(#/trades): 두 줄 모두 맨 앞 매수/매도, 캡처 연결 줄에 썸네일', async () => {
    await open('#/trades');
    await until(() => cdp.eval(visibleText(SELL.instrument)), '거래 내역에 합성 거래가 보이지 않음');
    const info = await inspectPairUntil(pair, '거래 내역');
    report.notes.push(`거래 내역 줄: ${JSON.stringify(info.rows)}`);
    assertRow(info.rows[0], BUY, { thumb: true, label: '거래 내역 매수 줄' });
    assertRow(info.rows[1], SELL, { thumb: false, label: '거래 내역 매도 줄' });
    assert((await overflow()) <= 0, '390px 가로 넘침');
    await snap('trades');
  });

  await check('달력 그날: 두 줄 모두 맨 앞 매수/매도, 캡처 연결 줄에 썸네일', async () => {
    await open('#/calendar');
    const day = `^${Y}년\\s*${M}월\\s*${D}일`;
    await clickAt(`[...document.querySelectorAll('button,[role=gridcell],a')].find(e=>{const n=(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\\s+/g,' ');const r=e.getBoundingClientRect();return new RegExp(${JSON.stringify(day)}).test(n)&&r.width>0&&!e.closest('[inert],[aria-hidden="true"]')})`, `${today} 칸`);
    await until(() => cdp.eval(visibleText(SELL.instrument)), '그날의 거래가 보이지 않음');
    const info = await inspectPairUntil(pair, '달력 그날');
    report.notes.push(`달력 그날 줄: ${JSON.stringify(info.rows)}`);
    assertRow(info.rows[0], BUY, { thumb: true, label: '달력 매수 줄' });
    assertRow(info.rows[1], SELL, { thumb: false, label: '달력 매도 줄' });
    assert((await overflow()) <= 0, '390px 가로 넘침');
    await snap('calendar-day');
  });

  await check('종목 화면: 캡처 연결 직접 입력 줄은 맨 앞 매수 + 썸네일', async () => {
    await open('#/instruments');
    const before = await cdp.eval('location.hash');
    // 이름을 품은 누를 수 있는 것 중 가장 안쪽(문서 순서에서 마지막)을 누른다.
    await clickAt(`[...document.querySelectorAll('button,a,[role=button],[role=link],li,tr')].filter(e=>(e.innerText||'').includes(${JSON.stringify(BUY.instrument)})&&e.getBoundingClientRect().width>0&&!e.closest('[inert],[aria-hidden="true"]')).pop()`, `종목 ${BUY.instrument}`);
    await until(async () => (await cdp.eval('location.hash')) !== before || (await cdp.eval(`[...document.querySelectorAll('img')].some(i=>(i.currentSrc||i.src||'').includes(${JSON.stringify(thumbSrc)}))`)), '종목 화면으로 들어가지 못함');
    await settle();
    let info;
    await until(async () => { info = await cdp.call(inspectByThumbnail, { word: BUY.word, assetId }); return !info.error && info.rows[0].thumbLoaded; }, '종목 화면 썸네일', 8000).catch(() => {});
    assert(info && !info.error, info?.error || '종목 화면을 살피지 못함');
    report.notes.push(`종목 화면 줄(썸네일 ${info.candidates}개 중): ${JSON.stringify(info.rows)}`);
    assertRow(info.rows[0], BUY, { thumb: true, label: '종목 화면 매수 줄' });
    assert((await overflow()) <= 0, '390px 가로 넘침');
    await snap('instrument');
  });

  await check('이 서버 밖 요청 0', async () => { assert.deepEqual(report.foreign_requests, [], '다른 출처 요청'); });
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
