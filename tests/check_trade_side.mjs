// 거래 줄 매수/매도·썸네일 UI 점검(Claude 검증). 기준: 계약 285~287행(main da9efd5, 0.12.1, 사용자 결정 2026-11-30)
//   "모든 거래 줄은 맨 앞에 매수/매도를 보인다. 자동 인식이든 직접 입력이든, 근거 캡처가 있든 없든 같다."
//   "거래 목록 줄에는 캡처 썸네일을 보이지 않는다. 자동 인식이든 직접 입력이든, 고친 거래든 같다. 대시보드 최근 거래·거래 내역·
//    날짜 상세·종목 상세 모두 같다. ... '자동 인식' 표시는 그대로 둔다." (0.11.1의 "자동 인식 거래에만 썸네일"을 대신한다)
//   285행 "최근 거래: 화면에는 recent 중 앞 5건만 보인다(API는 10건 그대로). 아래에 전체 보기(거래 내역)."
// 구현 내부(클래스·변수·전용 CSS)를 보지 않고 공개 DOM·글자·이미지 주소(/api/assets/{id}/thumbnail)·화면 위치만 본다.
// 실행(총괄 UI 슬롯 배정 뒤에만): node tests/check_trade_side.mjs   (MOA_TRADE_SIDE_WIDTH=390|360, 기본 390)
//   임시 MOA_DATA_DIR로 127.0.0.1:8772(MOA_TRADE_SIDE_PORT, 8771~8779만) 시험 서버와 헤드리스 Edge를 직접 띄우고, 끝나면 서버·Edge·
//   임시 자료·프로필을 지운다. 결과(report.json·PNG)는 TEMP moa-tside-results-* 에 남긴다.
//   서버는 tests/trade_side_server.py가 MOA_TEST_ROOT 트리의 create_app에 가짜 인식기(시험 경계 ocr)를 넣어 띄운다.
//   자동 인식 거래는 인식기로만 생기기 때문이다(계약). 인식기 글자는 단위 시험(moa_testkit.TRADE_SCREEN_TEXT)과 같은 꼴의 작은
//   지어낸 숫자이고, 만든 직후 그 거래의 수량·단가·금액·실현손익을 null로, 종목을 합성 이름으로 고친다(source는 읽기 전용이라 auto 그대로).
//   그래서 화면에는 금융 수치가 나오지 않는다(가짜 금융 수치 금지 규칙).
// 합성 자료: 계정 1, 지어낸 PNG 캡처 2장(자동 인식용 세로 1, 직접 입력 근거용 가로 1), 자동 인식 매수 1(오늘로 고침), 직접 입력 2건
//   (캡처 연결 매수 1, 캡처 없는 매도 1), 최근 거래 5건 확인용 지난 날짜 직접 입력 4건. 실제 캡처·계정·8765·8780은 쓰지 않는다.
// 확인하지 않는 것: 실제 Tesseract 인식으로 만든 거래 줄(가짜 인식기로 만든 auto 거래만 본다), 실제 휴대폰 터치·화면 읽기 프로그램.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
// 앱 트리: 기본은 이 스크립트가 든 저장소. MOA_TEST_ROOT로 다른 체크아웃(예: 통합 후보)의 앱을 띄울 수 있다(읽기만, 바꾸지 않음).
const ROOT = process.env.MOA_TEST_ROOT ? resolve(process.env.MOA_TEST_ROOT) : resolve(HERE, '..');
assert(existsSync(join(ROOT, 'app', 'main.py')), `앱 트리가 아닙니다: ${ROOT}`);
const LAUNCHER = join(HERE, 'trade_side_server.py');
const PORT = Number(process.env.MOA_TRADE_SIDE_PORT || 8772);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const WIDTH = Number(process.env.MOA_TRADE_SIDE_WIDTH || 390);
assert([390, 360].includes(WIDTH), '폭은 390 또는 360');
const HEIGHT = WIDTH === 360 ? 740 : 844;
const python = process.env.MOA_TEST_PYTHON || join(ROOT, '.venv', 'Scripts', 'python.exe');
const edgePath = [process.env.MOA_TEST_EDGE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(existsSync(python) && existsSync(LAUNCHER), 'Python(MOA_TEST_PYTHON)과 tests/trade_side_server.py가 필요합니다.');
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

const tag = randomBytes(2).toString('hex');
const BUY = { instrument: `합성종목가${tag}`, side: 'buy', word: '매수', source: 'manual' };     // 직접 입력, 캡처 연결
const SELL = { instrument: `합성종목나${tag}`, side: 'sell', word: '매도', source: 'manual' };   // 직접 입력, 캡처 없음
const AUTO = { instrument: `합성종목다${tag}`, side: 'buy', word: '매수', source: 'auto' };      // 자동 인식, 근거 캡처
// 인식기 글자: moa_testkit.TRADE_SCREEN_TEXT와 같은 꼴의 매수 한 줄(작은 지어낸 숫자, 만든 뒤 null로 고친다).
const OCR_TEXT = ['체결 내역', AUTO.instrument, '체결일 일평균체결단가 체결수량 체결금액', '구분 평균매수단가 잔고수량 손익금액(수익률)',
  '2026.01.29 100 3 300', '매수 100 3 -'].join('\n');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());   // YYYY-MM-DD(서울)
const [Y, M, D] = today.split('-').map(Number);

const dataDir = mkdtempSync(join(tmpdir(), 'moa-tside-data-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-tside-edge-'));
const output = mkdtempSync(join(tmpdir(), `moa-tside-results-${WIDTH}-`));
const report = { spec: '계약 285~287행(main da9efd5, 0.12.1)', base: BASE, root: ROOT, width: WIDTH, date: today, checks: [], console: [], notes: [], output };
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
// "보인다"는 눈에 보이는지로 판정한다(크기·visibility·hidden·inert). aria-hidden은 보조기기 노출이지 화면 표시가 아니라서 보지 않는다.
// 줄 하나를 살핀다: 글자가 매수/매도로 시작하는지, 줄에서 가장 왼쪽의 매수/매도 글자보다 완전히 왼쪽에 다른 글자가 없는지,
// 줄에 보이는 그림 수와 그중 이 거래 근거 캡처의 썸네일(읽힘 여부).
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
  const images = [...row.querySelectorAll('img')].filter(vis);
  const thumbs = assetId ? images.filter((i) => (i.currentSrc || i.src || '').includes(`/api/assets/${assetId}/thumbnail`)) : [];
  const t = thumbs[0];
  const tr = t && t.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  return {
    text: text.slice(0, 140), startsWithSide: text.startsWith(word), labelVisible: !!label, leftOf,
    label: label ? { text: own(label).slice(0, 20), left: Math.round(lr.left), ariaHidden: !!label.closest('[aria-hidden="true"]') } : null,
    images: images.length, thumbs: thumbs.length, thumbLoaded: !!(t && t.complete && t.naturalWidth > 0),
    thumbInRowHeight: !!(t && tr.bottom > rr.top && tr.top < rr.bottom),
    row: { tag: row.tagName.toLowerCase(), role: row.getAttribute('role'), top: Math.round(rr.top), height: Math.round(rr.height) },
  };
}

// 종목 이름으로 거래 줄을 찾는다. 줄 = 이름을 품은 가장 가까운 목록 항목(li·listitem·tr), 없으면 누를 수 있는 줄.
// heading을 주면 그 제목을 품고 모든 이름을 품는 가장 가까운 구역 안에서만 찾는다(홈의 종목별 표 같은 다른 목록과 섞이지 않게).
function inspectNamed({ heading, items }, describeRow) {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  // 보이는 main만 구역으로 쓴다. 문서의 첫 main은 로그인 화면(hidden)일 수 있다.
  let scope = [...document.querySelectorAll('main')].find((m) => vis(m)) || document.body;
  if (heading) {
    const h = [...document.querySelectorAll('body *')].find((e) => vis(e) && own(e).startsWith(heading) && own(e).length <= heading.length + 8);
    if (!h) return { error: `"${heading}" 제목을 찾지 못함` };
    let s = h.parentElement;
    while (s && !items.every((it) => (s.innerText || '').includes(it.instrument))) s = s.parentElement;
    if (!s) return { error: `"${heading}" 구역에 거래가 다 있지 않음` };
    scope = s;
  }
  const rows = [];
  for (const it of items) {
    const name = [...scope.querySelectorAll('*')].find((e) => vis(e) && own(e).includes(it.instrument));
    if (!name) return { error: `종목 이름이 보이지 않음: ${it.instrument}` };
    const row = name.closest('li,[role=listitem],tr') || name.closest('button,a,[role=button],[role=link]') || name.parentElement;
    rows.push(row);
  }
  if (new Set(rows).size !== rows.length) return { error: '두 거래가 한 줄로 잡힘(줄을 가르지 못함)' };
  return { rows: rows.map((row, i) => { row.scrollIntoView({ block: 'center' }); return describeRow(row, items[i].word, items[i].asset); }) };
}

// 종목 화면처럼 줄에 종목 이름이 없을 수 있는 곳: heading 제목 구역 안의 보이는 목록 항목을 모두 줄로 본다(썸네일로 찾지 않는다).
function inspectSection({ heading, word, asset }, describeRow) {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  const h = [...document.querySelectorAll('h1,h2,h3,h4,[role=heading]')].find((e) => vis(e) && own(e) === heading);
  if (!h) return { error: `"${heading}" 제목을 찾지 못함` };
  let s = h.parentElement;
  while (s && ![...s.querySelectorAll('li,[role=listitem]')].some(vis)) s = s.parentElement;
  if (!s) return { error: `"${heading}" 구역에 목록 항목이 없음` };
  const items = [...s.querySelectorAll('li,[role=listitem]')].filter(vis).filter((e) => !e.parentElement.closest('li,[role=listitem]'));
  return { count: items.length, rows: items.map((row) => { row.scrollIntoView({ block: 'center' }); return describeRow(row, word, asset); }) };
}

// 홈 최근 거래 구역: 제목을 품고 names를 모두 품는 가장 가까운 구역에서, all 중 보이는 종목 이름을 화면 위→아래 순서로,
// 그 이름들의 줄 수, 구역(없으면 한 단계 바깥) 안의 '전체 보기' 글자와 그것이 줄들 아래에 있는지.
function recentScope({ heading, names, all }) {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  const h = [...document.querySelectorAll('body *')].find((e) => vis(e) && own(e).startsWith(heading) && own(e).length <= heading.length + 8);
  if (!h) return { error: `"${heading}" 제목을 찾지 못함` };
  let s = h.parentElement;
  while (s && !names.every((n) => (s.innerText || '').includes(n))) s = s.parentElement;
  if (!s) return { error: `"${heading}" 구역에 거래가 다 있지 않음` };
  const found = [];
  for (const n of [...new Set([...names, ...all])]) {
    const e = [...s.querySelectorAll('*')].find((x) => vis(x) && own(x).includes(n));
    if (e) found.push({ n, e, top: e.getBoundingClientRect().top });
  }
  found.sort((a, b) => a.top - b.top);
  const rows = [...new Set(found.map((f) => f.e.closest('li,[role=listitem],tr') || f.e.closest('button,a,[role=button],[role=link]') || f.e.parentElement))];
  const bottom = Math.max(...rows.map((r) => r.getBoundingClientRect().bottom));
  const findMore = (root) => root && [...root.querySelectorAll('a,button,[role=link],[role=button]')].find((e) => vis(e) && (e.textContent || '').replace(/\s+/g, ' ').trim().startsWith('전체 보기'));
  const more = findMore(s) || findMore(s.parentElement);
  return { order: found.map((f) => f.n), rowCount: rows.length, more: more ? more.textContent.replace(/\s+/g, ' ').trim() : null,
    moreBelow: !!more && more.getBoundingClientRect().top >= bottom - 1 };
}

async function snap(name) {
  try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ }
}
async function check(name, fn) {
  const t = performance.now();
  try { await fn(); report.checks.push({ name, result: '통과', ms: Math.round(performance.now() - t) }); }
  catch (e) { report.checks.push({ name, result: '실패', reason: e.message }); await snap(`fail-${report.checks.length}`); }
}
// 화면 전환·조회가 끝날 때까지(끝이 있는 애니메이션·전환이 모두 멈춤).
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval(`document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`),
    '화면 전환이 끝나지 않음', 8000);
  await pause(150);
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

// 줄 검사 공통: 매수/매도가 맨 앞, 거래 목록 줄에는 썸네일이 없다(계약 287행, 0.12.1). 자동 인식 줄의 '자동 인식' 표시는 그대로.
function assertRow(info, item, label) {
  assert(info.startsWithSide, `${label}: 줄 글자가 "${item.word}"로 시작하지 않음 — "${info.text}"`);
  assert(info.labelVisible, `${label}: "${item.word}" 글자가 보이지 않음`);
  assert.deepEqual(info.leftOf, [], `${label}: 가장 왼쪽 "${item.word}" 글자보다 왼쪽에 다른 글자가 있음 ${JSON.stringify(info.leftOf)}`);
  assert.equal(info.images, 0, `${label}: 거래 목록 줄에 그림(썸네일)이 보임 — 자동 인식이든 직접 입력이든 보이지 않아야 한다`);
  if (item.source === 'auto') assert(info.text.includes('자동 인식'), `${label}: '자동 인식' 표시가 없음 — "${info.text}"`);
}
async function inspectUntil(fn, arg, label, ready) {
  let last;
  try { return await until(async () => { last = await cdp.call(fn, arg); return !last.error && ready(last) ? last : null; }, label, 8000); }
  catch {
    if (!last) throw new Error(`${label}: 페이지를 살피지 못함`);
    if (last.error) throw new Error(`${label}: ${last.error}`);
    return last;
  }
}
const rowsReady = () => () => true;
async function overflow() { return cdp.eval('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-window.innerWidth'); }
const api = (method, path, body) => cdp.eval(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ''}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);
async function upload(png, name) {
  return cdp.eval(`(async()=>{const b=Uint8Array.from(atob(${JSON.stringify(png.toString('base64'))}),c=>c.charCodeAt(0));const f=new FormData();
    f.append('files',new Blob([b],{type:'image/png'}),${JSON.stringify(name)});const r=await fetch('/api/assets',{method:'POST',body:f});return {status:r.status,body:await r.json()};})()`);
}

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  const env = { ...process.env, MOA_TEST_ROOT: ROOT, MOA_DATA_DIR: dataDir, MOA_UI_PORT: String(PORT), MOA_UI_OCR_TEXT: OCR_TEXT, MOA_OCR: 'off' };
  for (const name of Object.keys(env)) if (name.startsWith('MOA_GITHUB')) delete env[name];     // 외부 연동 없이
  server = spawn(python, [LAUNCHER], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' });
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
  for (const d of ['Page', 'Runtime', 'Network', 'Log', 'Debugger']) await cdp.send(`${d}.enable`);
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
  cdp.on('Log.entryAdded', async ({ entry }) => {
    if (!collectConsole || entry.level !== 'error') return;
    if (/manifest|icon/i.test(entry.text)) { report.notes.push(`제외한 콘솔(manifest·아이콘): ${entry.text.slice(0, 100)}`); return; }
    // 앱 출처 밖 스크립트(주소 없음 등)의 기록은 앱 오류로 세지 않고 출처 머리와 함께 따로 남긴다(check_f18_update_ui.mjs와 같음).
    const frame = entry.stackTrace?.callFrames?.[0];
    const url = entry.url || frame?.url || '';
    if (!url.startsWith(BASE)) {
      let head = '';
      if (frame?.scriptId) head = await cdp.send('Debugger.getScriptSource', { scriptId: frame.scriptId }).then((s) => s.scriptSource.slice(0, 160)).catch(() => '');
      (report.foreign_console ||= []).push({ text: entry.text.slice(0, 120), url, source_head: head });
      return;
    }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 140)} ${url}`);
  });

  // ---- 합성 자료 ----
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  const account = { username: `tside-${tag}`, password: randomBytes(12).toString('hex') };
  assert.equal((await api('POST', '/api/auth/setup', account)).status, 200, '합성 계정 만들기 실패');
  // 자동 인식용 세로 그림(가짜 인식기가 매수 한 줄을 읽는다) → 자동 인식 거래 1건
  const autoUp = await upload(syntheticPng(90, 200, randomBytes(1)[0]), 'synthetic-auto.png');
  assert.equal(autoUp.status, 200, `자동 인식용 캡처 올리기 실패 ${JSON.stringify(autoUp).slice(0, 200)}`);
  AUTO.asset = autoUp.body.items[0].id;
  const made = await until(async () => { const r = await api('GET', `/api/trades?asset_id=${AUTO.asset}`); return r.body?.items?.length ? r.body.items : null; },
    '가짜 인식기로 자동 인식 거래가 만들어지지 않음(시험 경계 ocr)', 10000);
  assert.equal(made.length, 1, `시험 전제: 자동 인식 거래 1건(${made.length})`);
  assert.deepEqual([made[0].source, made[0].side], ['auto', 'buy'], '시험 전제: source auto 매수');
  // 날짜도 오늘로 고친다(최근 거래 5건 안에 들고 달력 오늘 칸에 함께 보이게). source는 읽기 전용이라 auto 그대로다.
  const patched = await api('PATCH', `/api/trades/${made[0].id}`, { date: today, instrument: AUTO.instrument, quantity: null, price: null, amount: null, realized_pnl: null });
  assert.equal(patched.status, 200, `자동 거래 수치 지우기 실패 ${JSON.stringify(patched).slice(0, 200)}`);
  assert.deepEqual([patched.body.source, patched.body.quantity, patched.body.price, patched.body.amount], ['auto', null, null, null],
    '시험 전제: 고친 뒤에도 source auto, 수치 null');
  // 직접 입력 근거용 가로 그림(인식기는 빈 글자)
  const manualUp = await upload(syntheticPng(200, 90, randomBytes(1)[0]), 'synthetic-manual.png');
  assert.equal(manualUp.status, 200, '직접 입력 근거 캡처 올리기 실패');
  BUY.asset = manualUp.body.items[0].id;
  assert.equal((await api('GET', `/api/trades?asset_id=${BUY.asset}`)).body.total, 0, '시험 전제: 가로 그림에서는 자동 거래가 없다');
  for (const [item, asset] of [[BUY, BUY.asset], [SELL, null]]) {
    const r = await api('POST', '/api/trades', { date: today, instrument: item.instrument, side: item.side, quantity: null, price: null, amount: null,
      realized_pnl: null, asset_id: asset, note: '' });
    assert.equal(r.status, 200, `합성 거래 만들기 실패 ${JSON.stringify(r).slice(0, 200)}`);
    assert.equal(r.body.source, 'manual', '시험 전제: 직접 입력 거래');
  }
  // 최근 거래 5건 확인용: 지난 날짜의 직접 입력 4건(오늘 3건 + 이것 4건 = 7건, 화면은 앞 5건만)
  const daysAgo = (n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
  const EXTRA = [1, 2, 3, 4].map((n) => ({ instrument: `합성종목라${n}${tag}`, side: n % 2 ? 'buy' : 'sell', word: n % 2 ? '매수' : '매도', source: 'manual', date: daysAgo(n) }));
  for (const item of EXTRA) {
    const r = await api('POST', '/api/trades', { date: item.date, instrument: item.instrument, side: item.side, quantity: null, price: null, amount: null,
      realized_pnl: null, asset_id: null, note: '' });
    assert.equal(r.status, 200, `합성 거래 만들기 실패 ${JSON.stringify(r).slice(0, 200)}`);
  }
  report.seed = { assets: 2, trades: '오늘: 자동 인식 매수 1(캡처), 직접 입력 매수 1(캡처 연결), 직접 입력 매도 1(캡처 없음) / 지난 4일: 직접 입력 4',
    numbers: '모든 거래의 수량·단가·금액·실현손익 null' };
  collectConsole = true;
  const ALL = [BUY, SELL, AUTO];
  // 정렬(계약): 날짜 내림차순, 같은 날은 만든 시각 내림차순 → 오늘 3건(만든 역순) 다음 지난 날짜 순. 화면은 앞 5건만.
  const TOP5 = [SELL, BUY, AUTO, EXTRA[0], EXTRA[1]];
  const BEYOND = [EXTRA[2], EXTRA[3]];

  await check('홈 최근 거래: 앞 5건만(날짜·만든 시각 내림차순), 6·7번째는 안 보임, 아래에 전체 보기', async () => {
    await open('#/home');
    await until(() => cdp.eval(visibleText(AUTO.instrument)), '홈에 합성 거래가 보이지 않음');
    const names = [...TOP5, ...BEYOND].map((t) => t.instrument);
    const r = await inspectUntil(recentScope, { heading: '최근 거래', names: TOP5.map((t) => t.instrument), all: names }, '홈 최근 거래 구역', (v) => !v.error);
    report.notes.push(`최근 거래 구역: ${JSON.stringify(r)}`);
    assert.deepEqual(r.order, TOP5.map((t) => t.instrument), `최근 거래에 보이는 거래와 순서(계약 285행: recent 앞 5건) — ${JSON.stringify(r.order)}`);
    assert.equal(r.rowCount, 5, `최근 거래 줄 수 ${r.rowCount}(5여야 함)`);
    assert(r.more, "최근 거래 구역 아래 '전체 보기'가 없음");
    assert(r.moreBelow, "'전체 보기'가 최근 거래 줄들 아래에 있지 않음");
    await snap(`home-recent5-${WIDTH}`);
  });

  await check("홈 '전체 보기 (N건)': 건수는 실제 거래 수 7, 누르면 거래 내역", async () => {
    await open('#/home');
    await until(() => cdp.eval(visibleText(AUTO.instrument)), '홈에 합성 거래가 보이지 않음');
    const r = await inspectUntil(recentScope, { heading: '최근 거래', names: TOP5.map((t) => t.instrument), all: [] }, '홈 최근 거래 구역', (v) => !v.error && v.more);
    const n = /\((\d+)\s*건\)/.exec(r.more)?.[1];
    report.notes.push(`전체 보기 글자: "${r.more}"`);
    assert(n !== undefined, `'전체 보기' 옆에 건수가 없음(총괄 확인 항목: 5건보다 많으면 건수) — "${r.more}"`);
    assert.equal(Number(n), 7, `'전체 보기' 건수 ${n} — 합성 거래는 7건`);
    await clickAt(`[...document.querySelectorAll('a,button,[role=link],[role=button]')].find(e=>(e.textContent||'').replace(/\\s+/g,' ').trim().startsWith('전체 보기')&&e.getBoundingClientRect().width>0&&!e.closest('[inert],[hidden]'))`, "'전체 보기'");
    await until(async () => (await cdp.eval('location.hash')).startsWith('#/trades'), `'전체 보기'를 눌러도 거래 내역이 아님(${await cdp.eval('location.hash')})`);
  });

  await check('홈 최근 거래: 줄마다 맨 앞 매수/매도, 썸네일 없음(자동 인식 줄도), 자동 인식 표시는 그대로', async () => {
    await open('#/home');
    await until(() => cdp.eval(visibleText(AUTO.instrument)), '홈에 합성 거래가 보이지 않음');
    const info = await inspectUntil(inspectNamed, { heading: '최근 거래', items: ALL }, '홈 최근 거래', rowsReady());
    report.notes.push(`홈 줄: ${JSON.stringify(info.rows)}`);
    ALL.forEach((item, i) => assertRow(info.rows[i], item, `홈 ${item.source} ${item.word} 줄`));
    assert((await overflow()) <= 0, `${WIDTH}px 가로 넘침`);
    await snap(`home-recent-${WIDTH}`);
  });

  // 근거 캡처는 줄을 눌러 여는 수정 시트의 근거 캡처 링크에서 본다(계약 287행). 홈은 최근 거래 구역 안의 이름을 누른다(종목별 표와 섞이지 않게).
  const nameExpr = (name, heading) => `(()=>{const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[inert],[hidden]')};
    const own=e=>[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim();
    let s=[...document.querySelectorAll('main')].find(vis)||document.body;
    ${heading ? `const h=[...document.querySelectorAll('body *')].find(e=>vis(e)&&own(e).startsWith(${JSON.stringify(heading)})&&own(e).length<=${heading.length + 8});
    if(!h)return null;s=h.parentElement;while(s&&!(s.innerText||'').includes(${JSON.stringify(name)}))s=s.parentElement;if(!s)return null;` : ''}
    return [...s.querySelectorAll('*')].find(e=>vis(e)&&own(e).includes(${JSON.stringify(name)}))||null;})()`;
  for (const [label, item, where, heading] of [['자동 인식', AUTO, '#/home', '최근 거래'], ['직접 입력·캡처 연결', BUY, '#/trades', null]]) {
    await check(`수정 시트(${label}, ${where}): 줄을 누르면 수정 시트, '근거 캡처 보기'로 그 캡처 상세(사진이 읽힘)`, async () => {
      await open(where);
      await until(() => cdp.eval(visibleText(item.instrument)), `${where}에 합성 거래가 보이지 않음`);
      await clickAt(nameExpr(item.instrument, heading), `${item.instrument} 줄`);
      const linkExpr = `[...document.querySelectorAll('a,button,[role=link],[role=button]')].find(e=>(e.textContent||'').replace(/\\s+/g,' ').trim().startsWith('근거 캡처')&&e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[inert],[hidden]'))`;
      const text = await until(() => cdp.eval(`(()=>{const e=${linkExpr};return e?e.textContent.replace(/\\s+/g,' ').trim():null})()`), "줄을 눌러도 수정 시트의 '근거 캡처' 링크가 보이지 않음");
      report.notes.push(`수정 시트(${label}) 링크: "${text}"`);
      await snap(`sheet-${item.source}-${WIDTH}`);
      await clickAt(linkExpr, "'근거 캡처' 링크");
      await until(async () => (await cdp.eval('location.hash')).includes(item.asset), `'근거 캡처'를 눌러도 그 캡처(${item.asset}) 상세가 아님: ${await cdp.eval('location.hash')}`);
      await settle();
      const shown = await until(() => cdp.eval(`[...document.querySelectorAll('img')].some(i=>(i.currentSrc||i.src||'').includes('/api/assets/${item.asset}/')&&i.complete&&i.naturalWidth>0&&i.getBoundingClientRect().width>0&&!i.closest('[inert],[hidden]'))`),
        '캡처 상세에 그 사진이 보이지 않음');
      assert(shown);
      await snap(`sheet-to-capture-${item.source}-${WIDTH}`);
    });
  }

  for (const [label, item] of [['자동 인식', AUTO], ['직접 입력', BUY]]) {
    await check(`사진 상세(${label} 근거 캡처): 연결 거래 줄 맨 앞 매수`, async () => {
      await open(`#/asset/${item.asset}`);
      await until(() => cdp.eval(visibleText(item.instrument)), '사진 상세에 연결된 거래가 보이지 않음');
      const info = await inspectUntil(inspectNamed, { items: [{ ...item, asset: null }] }, `사진 상세(${label})`, () => true);
      report.notes.push(`사진 상세(${label}) 줄: ${JSON.stringify(info.rows)}`);
      assert(info.rows[0].startsWithSide && info.rows[0].labelVisible && info.rows[0].leftOf.length === 0, `사진 상세 줄: ${JSON.stringify(info.rows[0])}`);
      await snap(`capture-detail-${item.source}-${WIDTH}`);
    });
  }

  await check('거래 내역(#/trades): 줄마다 맨 앞 매수/매도, 썸네일 없음, 자동 인식 표시', async () => {
    await open('#/trades');
    await until(() => cdp.eval(visibleText(AUTO.instrument)), '거래 내역에 합성 거래가 보이지 않음');
    const items = [...ALL, ...EXTRA];
    const info = await inspectUntil(inspectNamed, { items }, '거래 내역', rowsReady());
    report.notes.push(`거래 내역 줄: ${JSON.stringify(info.rows)}`);
    items.forEach((item, i) => assertRow(info.rows[i], item, `거래 내역 ${item.source} ${item.instrument} 줄`));
    assert((await overflow()) <= 0, `${WIDTH}px 가로 넘침`);
    await snap(`trades-${WIDTH}`);
  });

  await check('달력 그날: 세 줄 맨 앞 매수/매도, 썸네일 없음(자동 인식 줄도)', async () => {
    await open('#/calendar');
    const day = `^${Y}년\\s*${M}월\\s*${D}일`;
    await clickAt(`[...document.querySelectorAll('button,[role=gridcell],a')].find(e=>{const n=(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\\s+/g,' ');const r=e.getBoundingClientRect();return new RegExp(${JSON.stringify(day)}).test(n)&&r.width>0&&!e.closest('[inert],[aria-hidden="true"]')})`, `${today} 칸`);
    await until(() => cdp.eval(visibleText(SELL.instrument)), '그날의 거래가 보이지 않음');
    const info = await inspectUntil(inspectNamed, { items: ALL }, '달력 그날', () => true);
    report.notes.push(`달력 그날 줄: ${JSON.stringify(info.rows)}`);
    ALL.forEach((item, i) => assertRow(info.rows[i], item, `달력 ${item.source} ${item.word} 줄`));
    assert((await overflow()) <= 0, `${WIDTH}px 가로 넘침`);
    await snap(`calendar-day-${WIDTH}`);
  });

  for (const item of [BUY, AUTO]) {
    await check(`종목 화면(${item.source === 'auto' ? '자동 인식' : '직접 입력·캡처 연결'}): 줄 맨 앞 매수, 썸네일 없음`, async () => {
      await open('#/instruments');
      const before = await cdp.eval('location.hash');
      // 이름을 품은 누를 수 있는 것 중 가장 안쪽(문서 순서에서 마지막)을 누른다.
      await clickAt(`[...document.querySelectorAll('button,a,[role=button],[role=link],li,tr')].filter(e=>(e.innerText||'').includes(${JSON.stringify(item.instrument)})&&e.getBoundingClientRect().width>0&&!e.closest('[inert],[aria-hidden="true"]')).pop()`, `종목 ${item.instrument}`);
      await until(async () => (await cdp.eval('location.hash')) !== before || (await cdp.eval(visibleText('거래 내역에서 보기'))), '종목 화면으로 들어가지 못함');
      await settle();
      const info = await inspectUntil(inspectSection, { heading: '거래', word: item.word, asset: item.asset }, `종목 화면 ${item.instrument}`,
        (r) => r.count === 1);
      report.notes.push(`종목 화면(${item.source}) 줄 ${info.count}개: ${JSON.stringify(info.rows)}`);
      assert.equal(info.count, 1, `종목 화면의 거래 줄 수 ${info.count}(1이어야 함)`);
      assertRow(info.rows[0], item, `종목 화면 ${item.source} 줄`);
      assert((await overflow()) <= 0, `${WIDTH}px 가로 넘침`);
      await snap(`instrument-${item.source}-${WIDTH}`);
    });
  }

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
  for (let i = 0; i < 30 && (await portOpen()); i++) await pause(200);
  report.server_stopped = !(await portOpen());
  for (const dir of [profile, dataDir]) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.notes.push(`임시 폴더 정리 필요: ${dir}`); } }
  const failed = report.checks.filter((c) => c.result !== '통과').length;
  report.summary = `${report.checks.length - failed}개 통과, ${failed}개 실패`;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
