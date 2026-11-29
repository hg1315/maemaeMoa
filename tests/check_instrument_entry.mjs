// F9 독립 UI 회귀 검사 + F10 인식 칩의 거래 입력 계약(101acac).
// 2D9yeT는 이전 F9 버전의 실행 결과다. F10으로 바꾼 칩 검사는 아직 실행하지 않았다.
// 실행(별도 승인 후): node tests/check_instrument_entry.mjs <seeded-assets.json> [--f10|--f10-only|--f10-cards-only]
// backend가 계정/합성 fixture/8774 서버를 준비한다. 이 파일은 setup·seed를 하지 않는다.
// fixture-preflight는 초기값을 엄격히 검사한다. 재실행 전에는 새 fixture 또는 승인된 합성
// user-metadata의 instruments 초기 복원이 필요하다. 이전 실행의 저장을 무변경으로 오인하지 않는다.
// Node 내장 WebSocket/CDP만 사용한다. 임시 프로필과 이 프로세스가 시작한 Edge만 종료한다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';

const BASE = 'http://127.0.0.1:8774';
const cardsOnly = process.argv.slice(3).includes('--f10-cards-only');
const f10Only = cardsOnly || process.argv.slice(3).includes('--f10-only');
const fixturePath = process.argv[2];
if (!fixturePath || fixturePath.startsWith('--')) {
  console.error('사용법: node tests/check_instrument_entry.mjs <seeded-assets.json> [--f10|--f10-only|--f10-cards-only]');
  process.exit(2);
}
const fixtures = JSON.parse(readFileSync(resolve(fixturePath), 'utf8'));
assert(Array.isArray(fixtures) && fixtures.length, 'fixture는 비어 있지 않은 배열이어야 합니다.');
for (const f of fixtures) {
  assert(/^[a-f0-9-]{36}$/i.test(f.asset_id), '합성 fixture asset_id가 필요합니다.');
  assert.equal(new URL(f.url).origin, BASE, '8774 시험 fixture만 허용합니다.');
}
const fixture = (name) => {
  const item = fixtures.find((f) => f.case === name);
  assert(item, `fixture 누락: ${name}`);
  return item;
};
for (const name of ['ocr-two', 'ocr-none', 'ocr-failed', 'user-metadata']) fixture(name);
if (f10Only || process.argv.slice(3).includes('--f10')) {
  for (const name of ['trade-one', 'trade-many']) fixture(name);
}
const edgePath = [
  process.env.MOA_TEST_EDGE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((path) => path && existsSync(path));
assert(edgePath, 'Edge 실행 파일을 찾을 수 없습니다.');
assert.equal(typeof WebSocket, 'function', '내장 WebSocket을 지원하는 Node가 필요합니다.');

const runDir = mkdtempSync(join(tmpdir(), 'moa-f9-edge-'));
const profile = join(runDir, 'profile');
const output = mkdtempSync(join(tmpdir(), 'moa-f9-ui-results-'));
const report = { base: BASE, fixture: resolve(fixturePath), output, checks: [], manual: [], errors: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 7000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await action();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(message);
}

class CDP {
  constructor(socket) {
    this.ws = socket; this.seq = 0; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const waiting = this.pending.get(message.id);
        if (!waiting) return;
        this.pending.delete(message.id); clearTimeout(waiting.timer);
        if (message.error) waiting.reject(new Error(JSON.stringify(message.error)));
        else waiting.resolve(message.result);
      } else for (const listener of this.listeners.get(message.method) || []) {
        Promise.resolve().then(() => listener(message.params)).catch((error) => report.errors.push(error.message));
      }
    });
    socket.addEventListener('close', () => {
      for (const waiting of this.pending.values()) {
        clearTimeout(waiting.timer); waiting.reject(new Error('CDP 연결 종료'));
      }
      this.pending.clear();
    });
  }
  on(method, callback) {
    const list = this.listeners.get(method) || []; list.push(callback); this.listeners.set(method, list);
  }
  send(method, params = {}) {
    return new Promise((resolveCall, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP 시간 초과: ${method}`)); }, 12000);
      this.pending.set(id, { resolve: resolveCall, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async call(node, fn, args = []) {
    const { object } = await this.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
    try {
      const result = await this.send('Runtime.callFunctionOn', {
        objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })),
        awaitPromise: true, returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    } finally { await this.send('Runtime.releaseObject', { objectId: object.objectId }); }
  }
}

let edge, cdp, exited = false, nativeAccept = false, mutationMode = 'normal';
let permittedAsset = null;
let tradeReadFault = null;
let searchReadProbe = null, sessionActionsAllowed = false;
const sessionRequests = [];
const mutations = [], held = [], violations = [];
const label = (node) => node.name?.value || '';
const norm = (name) => name.normalize('NFC').toLowerCase().replace(/\s/gu, '');
const sameNames = (a, b) => assert.deepEqual(a.map(norm).sort(), b.map(norm).sort());

async function nodes() { return (await cdp.send('Accessibility.getFullAXTree')).nodes; }
function inScope(node, scope, all) {
  if (!scope) return true;
  const map = new Map(all.map((n) => [n.nodeId, n]));
  for (let current = node; current; current = map.get(current.parentId)) if (current.nodeId === scope.nodeId) return true;
  return false;
}
async function find(roles, name, scope = null, required = true) {
  const all = await nodes();
  const matches = [];
  for (const node of all) {
    if (node.ignored || !node.backendDOMNodeId || !roles.includes(node.role?.value) ||
        !name.test(label(node)) || !inScope(node, scope, all)) continue;
    const visible = await cdp.call(node, `function() {
      const r = this.getBoundingClientRect(), s = getComputedStyle(this);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !this.closest('[inert],[aria-hidden="true"]');
    }`);
    if (visible) matches.push(node);
  }
  assert(matches.length <= 1, `역할/이름이 모호합니다: ${roles.join('/')} ${name} (${matches.map(label).join(', ')})`);
  if (required) assert(matches.length, `접근성 요소 없음: ${roles.join('/')} ${name}`);
  return matches[0];
}
async function instrumentDialog(required = true) {
  return find(['dialog'], /^종목 (입력|수정)$/, null, required);
}
async function editor(required = true) {
  const dialog = await instrumentDialog(required);
  if (!dialog) return null;
  const field = await find(['textbox', 'combobox', 'searchbox'], /종목/, dialog);
  return { field, dialog };
}
async function key(keyName, code, virtualKey, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, modifiers,
    ...(keyName === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: virtualKey, modifiers });
}
async function press(node, keyboard = false) {
  await cdp.call(node, 'function() { this.scrollIntoView({block:"center",behavior:"instant"}); this.focus(); }');
  if (keyboard) await key('Enter', 'Enter', 13);
  else {
    const point = await until(() => cdp.call(node, `function() {
      const r=this.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
      if (!this.contains(document.elementFromPoint(x,y))) return null;
      return {x,y};
    }`), '클릭 대상이 다른 요소에 가려졌습니다.');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  }
}
async function type(node, text) {
  await cdp.call(node, 'function() { this.focus(); }');
  await key('a', 'KeyA', 65, 2);
  await cdp.send('Input.insertText', { text });
}
async function api(path) {
  return cdp.eval(`(async () => {
    const r = await fetch(${JSON.stringify(path)}, {cache:'no-store'});
    if (!r.ok) throw new Error('시험 API 읽기 실패: '+r.status);
    return r.json();
  })()`);
}
async function snapshot(assetId) {
  const asset = await api(`/api/assets/${assetId}`);
  const trades = [];
  for (let offset = 0; ; offset += 500) {
    const page = await api(`/api/trades?limit=500&offset=${offset}`);
    trades.push(...page.items);
    if (trades.length >= page.total) break;
    assert(page.items.length && offset < 10000, '시험 fixture 거래 목록 한도 초과');
  }
  return { asset, trades };
}
function onlyInstrumentsChanged(before, after, expected) {
  sameNames(after.asset.instruments, expected);
  assert.equal(new Set(after.asset.instruments.map(norm)).size, after.asset.instruments.length, '서버 종목 중복');
  const stripped = (asset) => {
    const copy = structuredClone(asset); delete copy.instruments;
    // 사용자 지정 출처 표시는 기존 OCR 계약에 따라 instruments만 applied에서 빠질 수 있다.
    if (copy.analysis?.applied) copy.analysis.applied = copy.analysis.applied.filter((name) => name !== 'instruments');
    return copy;
  };
  assert.deepEqual(stripped(after.asset), stripped(before.asset), '다른 사진 필드가 변경됐습니다.');
  assert(!after.asset.analysis.applied.includes('instruments'), '저장한 종목이 계속 자동 반영 값으로 표시됩니다.');
  assert.deepEqual(after.trades, before.trades, '거래가 변경됐습니다.');
}
async function photoVisible(assetId) {
  return cdp.eval(`Array.from(document.images).some(img => {
    const r=img.getBoundingClientRect();
    return r.width>0 && r.height>0 && new URL(img.currentSrc || img.src).pathname.startsWith('/api/assets/${assetId}/');
  })`);
}
async function navigate(url) {
  assert.equal(new URL(url, BASE).origin, BASE);
  await cdp.send('Page.navigate', { url: new URL(url, BASE).href });
  await until(() => cdp.eval('document.readyState === "complete"'), '페이지 준비 시간 초과');
  // SPA 진입/종료 전환 도중의 이전 사진을 새 화면으로 오인하지 않는다.
  await cdp.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  await sleep(300);
}
async function context(f, kind) {
  if (kind === 'review') {
    // 기존 F8 확인 화면의 공개 주소를 사용한다. F9 기대값은 계약에서만 정한다.
    await navigate(`${BASE}/#/review?ids=${encodeURIComponent(f.asset_id)}`);
    await until(() => photoVisible(f.asset_id), '거래 확인에 원래 사진이 표시되지 않습니다.');
  } else {
    await navigate(f.url);
    await until(() => photoVisible(f.asset_id), '원래 사진이 표시되지 않습니다.');
    if (kind === 'expanded') {
      await press(await find(['button', 'link'], /^원본 크게 보기$/));
      await until(() => find(['dialog'], /^원본 크게 보기$/, null, false), '사진 확대 화면이 열리지 않습니다.');
    }
  }
  assert(await photoVisible(f.asset_id), '진입점의 사진이 fixture와 다릅니다.');
  await until(() => find(['button', 'link'], /^종목 (입력|수정)$/, null, false), '종목 입력/수정 진입점 없음');
  return cdp.eval('location.href');
}
async function openEditor(keyboard = false) {
  const opener = await find(['button', 'link'], /^종목 (입력|수정)$/);
  await press(opener, keyboard);
  await until(() => instrumentDialog(false), '종목 시트를 열지 못했습니다.');
  const result = await editor();
  await key('Tab', 'Tab', 9);
  assert(await cdp.call(result.dialog, 'function(){return this.contains(document.activeElement);}'), 'Tab 초점이 시트 밖으로 빠졌습니다.');
  return result;
}
async function addName(text) {
  const { field, dialog } = await editor();
  await type(field, text);
  await press(await find(['button'], /^추가$/, dialog));
  assert(await cdp.call(dialog, 'function(name){return this.textContent.includes(name);}', [text]), '추가한 초안 종목이 보이지 않습니다.');
}
async function closeEditor() {
  const { dialog } = await editor(); nativeAccept = true;
  try {
    await press(await find(['button'], /^(취소|닫기)$/, dialog));
    await sleep(150);
    const discard = await find(['button'], /버리|저장하지 않|나가기/, null, false);
    if (discard) await press(discard);
    await until(async () => !await instrumentDialog(false), '취소 후 종목 시트가 닫히지 않습니다.');
  } finally { nativeAccept = false; }
}
async function returned(f, url) {
  assert.equal(await cdp.eval('location.href'), url, '원래 사진/확인 URL로 돌아오지 않았습니다.');
  assert(await photoVisible(f.asset_id), '복귀 후 원래 사진이 없습니다.');
  assert(await cdp.eval(`(() => {
    const e=document.activeElement;
    return /종목 (입력|수정)/.test(e?.getAttribute('aria-label') || e?.textContent || '');
  })()`), '종료 뒤 종목 진입점으로 초점이 돌아오지 않았습니다.');
}
async function layout(name) {
  const { dialog } = await editor();
  const metrics = await cdp.call(dialog, `function() {
    const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden';};
    const controls=Array.from(this.querySelectorAll('button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=option]')).filter(visible);
    return {
      width:innerWidth,scrollWidth:document.documentElement.scrollWidth,
      small:controls.filter(e=>{const r=e.getBoundingClientRect();return r.width<43.5||r.height<43.5;}).map(e=>e.getAttribute('aria-label')||e.textContent||e.tagName),
      smallFont:controls.filter(e=>e.matches('input,select,textarea')&&parseFloat(getComputedStyle(e).fontSize)<16).map(e=>e.getAttribute('aria-label')||e.tagName)
    };
  }`);
  const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, `${name}.png`), Buffer.from(png.data, 'base64'));
  report.checks.push({ name: `${name}-layout`, metrics });
  assert(metrics.scrollWidth <= metrics.width + 1, '가로 넘침');
  assert.deepEqual(metrics.small, [], '44px 미만 조작 대상');
  assert.deepEqual(metrics.smallFont, [], '16px 미만 입력');
}
async function check(name, fn) {
  const started = Date.now();
  try { await fn(); report.checks.push({ name, result: '통과', ms: Date.now() - started }); console.log(`통과: ${name}`); }
  catch (error) {
    report.checks.push({ name, result: error.message.startsWith('준비 부족:') ? '준비 부족' : '실패', reason: error.message });
    console.log(`실패: ${name}: ${error.message}`);
    if (!error.message.startsWith('준비 부족:')) {
      try {
        const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(output, `${name}-failure.png`), Buffer.from(png.data, 'base64'));
      } catch { /* 원래 실패를 보존한다. */ }
    }
    // 동일한 도구 준비 실패를 다른 시나리오에서 반복하지 않고 즉시 정리한다.
    throw error;
  }
  finally {
    mutationMode = 'normal';
    for (const requestId of held.splice(0)) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
  }
}

try {
  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--no-default-browser-check', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  let spawnError;
  edge.on('error', (error) => { spawnError = error; });
  edge.on('exit', () => { exited = true; });
  const port = await until(() => {
    if (spawnError) throw spawnError;
    const file = join(profile, 'DevToolsActivePort');
    return existsSync(file) && Number(readFileSync(file, 'utf8').split('\n')[0]);
  }, '임시 Edge 시작 시간 초과', 12000);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page'); assert(target, '새 Edge 페이지 없음');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveSocket, reject) => { ws.addEventListener('open', resolveSocket, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  cdp = new CDP(ws);
  cdp.on('Page.javascriptDialogOpening', async () => {
    await cdp.send('Page.handleJavaScriptDialog', { accept: nativeAccept });
  });
  cdp.on('Runtime.exceptionThrown', (event) => report.errors.push(event.exceptionDetails.exception?.description || event.exceptionDetails.text));
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Accessibility.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
  await navigate(`${BASE}/`);
  const loginStatus = await cdp.eval(`fetch('/api/auth/login', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'f9-test',password:'f9-test-password-2026'})}).then(r=>r.status)`);
  assert.equal(loginStatus, 200, 'backend가 준비한 가짜 시험 계정 로그인 실패');
  // hash만 바꾸면 로그인 전 SPA 상태가 남는다. 쿠키를 받은 뒤 앱을 새로 읽는다.
  await cdp.send('Page.reload');
  await sleep(600);
  await until(() => cdp.eval(`Array.from(document.querySelectorAll('input[type=password]')).every(e=>e.getBoundingClientRect().height===0)`), '시험 계정 로그인 후 화면 전환 실패');

  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== BASE) {
      violations.push('시험 출처 밖 요청'); await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return;
    }
    if (tradeReadFault && request.method === 'GET' && url.pathname === '/api/trades' &&
        url.searchParams.get('asset_id') === tradeReadFault.assetId) {
      tradeReadFault.hits += 1;
      await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 500,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify({ detail: 'F10 합성 거래 조회 실패입니다. 다시 시도해 주세요.' })).toString('base64') });
      return;
    }
    if (searchReadProbe && request.method === 'GET' && url.pathname === '/api/assets' &&
        url.searchParams.get('q') === searchReadProbe.query) searchReadProbe.hits += 1;
    if (sessionActionsAllowed && request.method === 'POST' &&
        ['/api/auth/logout', '/api/auth/login'].includes(url.pathname)) {
      sessionRequests.push({ method: request.method, path: url.pathname }); // 가짜 비밀번호/쿠키를 기록하지 않는다.
      await cdp.send('Fetch.continueRequest', { requestId }); return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      let body;
      try { body = JSON.parse(request.postData || 'null'); } catch { /* 아래에서 거절한다. */ }
      const valid = request.method === 'PATCH' && url.pathname === `/api/assets/${permittedAsset}` &&
        body && Object.keys(body).length === 1 && Array.isArray(body.instruments);
      mutations.push({ method: request.method, path: url.pathname, keys: body && Object.keys(body), instruments: body?.instruments });
      if (!valid) {
        violations.push('instruments 외 쓰기 요청'); await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return;
      }
      if (mutationMode === 'fail') {
        await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 500, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
          body: Buffer.from(JSON.stringify({ detail: 'F9 시험 저장 실패입니다. 다시 시도해 주세요.' })).toString('base64') }); return;
      }
      if (mutationMode === 'hold') { held.push(requestId); return; }
    }
    await cdp.send('Fetch.continueRequest', { requestId });
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });

  if (cardsOnly) {
    await check('f10-date-cards-comparison-capture', async () => {
      const f = fixture('trade-one'), before = await snapshot(f.asset_id);
      const date = before.asset.dates[0];
      assert(date, '날짜 카드 촬영용 합성 날짜 없음');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1100, deviceScaleFactor: 1, mobile: true });
      await navigate(`${BASE}/#/calendar?date=${date}&month=${date.slice(0, 7)}`);
      const trade = await until(() => find(['heading'], /^이날의 거래$/, null, false), '이날의 거래 제목 없음');
      const captures = await until(() => find(['heading'], /^이날의 캡처$/, null, false), '이날의 캡처 제목 없음');
      await until(() => photoVisible(f.asset_id), '촬영용 합성 사진이 그리드에 없습니다.');
      await cdp.call(trade, 'function(){this.closest("section,article").scrollIntoView({block:"start",behavior:"instant"});}');
      const metrics = [];
      for (const node of [trade, captures]) metrics.push(await cdp.call(node, `function(){
        const e=this.closest('section,article'),r=e.getBoundingClientRect(),s=getComputedStyle(e);
        return {top:r.top,bottom:r.bottom,width:r.width,padding:s.padding,borderRadius:s.borderRadius,background:s.backgroundColor};
      }`));
      assert(metrics.every((r) => r.top >= 0 && r.bottom < 1020), '두 날짜 카드가 한 화면에 모두 보이지 않습니다.');
      const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(output, 'f10-day-cards-comparison.png'), Buffer.from(png.data, 'base64'));
      report.checks.push({ name: 'f10-date-cards-bounds', metrics });
      assert.deepEqual(await snapshot(f.asset_id), before);
      assert.equal(mutations.length, 0);
    });
  } else {
  await check('fixture-preflight', async () => {
    for (const f of fixtures) {
      const asset = await api(`/api/assets/${f.asset_id}`);
      assert.equal(asset.analysis.state, f.expected.state);
      sameNames(asset.instruments, f.expected.instruments);
      if (f.expected.dates) assert.deepEqual(asset.dates, f.expected.dates);
      if (f.expected.note !== undefined) assert.equal(asset.note, f.expected.note);
      if (f.expected.tags) assert.deepEqual(asset.tags, f.expected.tags);
    }
  });

  if (!f10Only) {
  for (const kind of ['detail', 'expanded', 'review']) await check(`core-${kind}`, async () => {
    const f = fixture('user-metadata'); permittedAsset = f.asset_id;
    const before = await snapshot(f.asset_id);
    const url = await context(f, kind);
    const count = mutations.length;
    await openEditor(); await addName(`F9취소${kind}`); await closeEditor();
    await returned(f, url);
    assert.equal(mutations.length, count, '취소가 서버 쓰기를 발생시켰습니다.');
    assert.deepEqual(await snapshot(f.asset_id), before, '취소 후 서버 변경');

    await openEditor();
    const { field, dialog } = await editor();
    await type(field, 'NAV'); // 검색 접두어 자체가 종목이 되면 안 된다.
    const candidate = await until(() => find(['button', 'option'], /^NAVER(?:$| ·| 추가| 선택)/, dialog, false), 'NAVER 로컬 후보 없음');
    await press(candidate);
    const directName = `F9직접${kind}`;
    await addName(directName);
    assert.equal(mutations.length, count, '저장 전 서버 쓰기');
    assert.deepEqual(await snapshot(f.asset_id), before, '저장 전 서버 변경');
    const draft = await cdp.call(dialog, 'function(){return this.textContent;}');
    assert(draft.includes('NAVER') && draft.includes(directName), '편집 종목 누락');
    mutationMode = 'fail';
    await press(await find(['button'], /^저장$/, dialog));
    await until(() => cdp.eval(`document.body.textContent.includes('F9 시험 저장 실패')`), '한국어 저장 오류 이유가 표시되지 않습니다.');
    const failedEditor = await editor();
    const retained = await cdp.call(failedEditor.dialog, 'function(){return this.textContent;}');
    assert(retained.includes('NAVER') && retained.includes(directName), '실패 시 초안 유실');
    assert.deepEqual(await snapshot(f.asset_id), before, '합성 실패가 서버를 변경했습니다.');

    mutationMode = 'hold';
    const retryCount = mutations.length;
    const save = await find(['button'], /^(다시 )?저장$/, failedEditor.dialog);
    await press(save); await press(save); await press(save); await key('Enter', 'Enter', 13);
    await until(() => held.length, '재시도 저장 요청 없음'); await sleep(350);
    assert.equal(mutations.length - retryCount, 1, '저장 중 중복 제출');
    mutationMode = 'normal';
    for (const requestId of held.splice(0)) await cdp.send('Fetch.continueRequest', { requestId });
    await until(async () => !await instrumentDialog(false), '저장 성공 뒤 시트가 닫히지 않습니다.');
    const after = await snapshot(f.asset_id);
    onlyInstrumentsChanged(before, after, [...new Map([...before.asset.instruments, 'NAVER', directName].map((name) => [norm(name), name])).values()]);
    assert(!after.asset.instruments.some((name) => norm(name) === 'nav'), '후보 검색 접두어 NAV가 별도 종목으로 저장됐습니다.');
    await returned(f, url);
    for (const name of after.asset.instruments) assert(await cdp.eval(`document.body.textContent.includes(${JSON.stringify(name)})`), '서버 반환 종목이 복귀 화면에 없습니다.');
  });

  await check('recognized-chip-entry', async () => {
    const f = fixture('ocr-two'); permittedAsset = f.asset_id;
    const before = await snapshot(f.asset_id), count = mutations.length;
    const url = await context(f, 'detail');
    const matching = before.trades.filter((trade) =>
      (trade.asset_id === f.asset_id || trade.asset_ids?.includes(f.asset_id)) && norm(trade.instrument || '') === norm('삼성전자'));
    assert.equal(matching.length, 0, '이 칩 검사는 해당 종목 거래가 없는 합성 fixture를 요구합니다.');
    await press(await find(['button', 'link'], /^삼성전자(?:$|\s*·\s*거래)/));
    const dialog = await until(() => find(['dialog'], /^거래 입력$/, null, false), 'F10: 인식 종목 칩이 거래 입력으로 연결되지 않습니다.');
    assert(!await instrumentDialog(false), '인식 종목 칩이 사진 종목 수정으로 연결됐습니다.');
    const instrument = await find(['textbox', 'combobox'], /^종목(?:$|[ (])/, dialog);
    assert.equal(await cdp.call(instrument, 'function(){return this.value;}'), '삼성전자', '선택 종목이 거래 초안에 없습니다.');
    if (before.asset.dates.length === 1) {
      const date = await find(['Date', 'textbox', 'combobox'], /^날짜(?:$|[ (])/, dialog);
      assert.equal(await cdp.call(date, 'function(){return this.value;}'), before.asset.dates[0], '사진 기록 날짜가 거래 초안과 다릅니다.');
    }
    for (const name of ['수량', '단가', '금액', '실현손익']) {
      const number = await find(['textbox', 'spinbutton'], new RegExp(`^${name}(?:$|[ (])`), dialog, name !== '실현손익');
      if (number) assert.equal(await cdp.call(number, 'function(){return this.value;}'), '', `${name}을 추측해서 채웠습니다.`);
    }
    await press(await find(['button'], /^(취소|닫기)$/, dialog));
    await until(async () => !await find(['dialog'], /거래/, null, false), '거래 입력 취소 후 닫히지 않습니다.');
    assert.deepEqual(await snapshot(f.asset_id), before); assert.equal(mutations.length, count);
    assert.equal(await cdp.eval('location.href'), url);
    assert(await cdp.eval(`(() => {const e=document.activeElement;return (e?.getAttribute('aria-label')||e?.textContent||'').includes('삼성전자');})()`), '닫은 후 누른 종목 칩으로 초점이 돌아오지 않습니다.');
  });

  await check('metadata-note-draft-kept', async () => {
    const f = fixture('user-metadata'); permittedAsset = f.asset_id;
    const before = await snapshot(f.asset_id);
    await context(f, 'detail');
    await press(await find(['DisclosureTriangle', 'button'], /^정보 고치기$/));
    const note = await find(['textbox'], /^메모$/);
    const draft = 'F9 저장하지 않은 메모 초안';
    await type(note, draft);
    await openEditor(); await addName('F9메모초안검증');
    const { dialog } = await editor();
    await press(await find(['button'], /^저장$/, dialog));
    await until(async () => !await instrumentDialog(false), '종목 저장 뒤 시트가 닫히지 않습니다.');
    const after = await snapshot(f.asset_id);
    onlyInstrumentsChanged(before, after, [...new Map([...before.asset.instruments, 'F9메모초안검증'].map((name) => [norm(name), name])).values()]);
    const retained = await find(['textbox'], /^메모$/);
    assert.equal(await cdp.call(retained, 'function(){return this.value;}'), draft, '종목 저장 후 기존 메모 초안이 유실됐습니다.');
    assert.equal(after.asset.note, before.asset.note, '미저장 메모가 서버에 저장됐습니다.');
  });

  await check('keyboard-entry-and-tab', async () => {
    const f = fixture('ocr-none'); permittedAsset = f.asset_id;
    const before = await snapshot(f.asset_id), count = mutations.length;
    const url = await context(f, 'detail'); await openEditor(true); await closeEditor();
    await returned(f, url);
    assert.deepEqual(await snapshot(f.asset_id), before); assert.equal(mutations.length, count);
  });

  // 네 viewport/theme 조합은 순차 실행하며 사진에 종목이 없는/있는 상태를 함께 확인한다.
  for (const width of [360, 390]) for (const theme of ['light', 'dark']) await check(`sheet-${width}-${theme}`, async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    const f = fixture(width === 360 ? 'ocr-none' : 'ocr-two'); permittedAsset = f.asset_id;
    const before = await snapshot(f.asset_id), count = mutations.length;
    const url = await context(f, 'detail'); await openEditor();
    await layout(`sheet-${width}-${theme}`); await closeEditor(); await returned(f, url);
    assert.deepEqual(await snapshot(f.asset_id), before); assert.equal(mutations.length, count);
  });

  await check('failed-ocr-direct-entry', async () => {
    const f = fixture('ocr-failed'); permittedAsset = f.asset_id;
    const before = await snapshot(f.asset_id), count = mutations.length;
    await context(f, 'detail'); await openEditor(); await addName('F9인식실패직접입력'); await closeEditor();
    assert.deepEqual(await snapshot(f.asset_id), before); assert.equal(mutations.length, count);
  });
  }

  if (f10Only || process.argv.slice(3).includes('--f10')) {
    const { runF10Experience } = await import('./check_experience.mjs');
    await runF10Experience({ cdp, find, press, type, key, api, navigate, until, fixture, fixtures,
      editor, openEditor, closeEditor, snapshot, mutations, report, check,
      withTradeReadFailure: async (assetId, action) => {
        tradeReadFault = { assetId, hits: 0 };
        try {
          await action();
          assert(tradeReadFault.hits > 0, '준비 부족: 지정 사진의 거래 조회 요청을 합성 실패로 재현하지 못했습니다.');
        } finally { tradeReadFault = null; }
      },
      withSearchReadProbe: async (query, action) => {
        searchReadProbe = { query, hits: 0 };
        try {
          await action();
          await until(() => searchReadProbe.hits > 0, '긴 검색어 전체로 검색 요청이 나가지 않았습니다.');
        } finally { searchReadProbe = null; }
      },
      withSessionActions: async (action) => {
        sessionActionsAllowed = true;
        try { await action(); } finally { sessionActionsAllowed = false; }
      },
      loginTestAccount: async () => {
        const status = await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'f9-test',password:'f9-test-password-2026'})}).then(r=>r.status)`);
        assert.equal(status, 200, '가짜 시험 계정 세션 복구 실패');
      },
      screenshot: async (name) => {
        const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(output, `${name}.png`), Buffer.from(png.data, 'base64'));
      },
    });
  }
  }

  report.manual.push('기존 메타폼의 태그 초안 및 다른 폼에서 편집 중인 종목 초안의 보존/공유');
  report.manual.push('항목 제거, OCR 미완료 상태에서 진입·결과 갱신과 미저장 편집 경합');
  report.manual.push('미저장 확인에서 계속 편집 선택, 브라우저·Android 뒤로 가기, 실제 키보드가 저장 버튼을 가리지 않는지');
  report.manual.push('화면 낭독기 오류 안내, 일반 움직임 설정의 애니메이션, 실제 기기에서 확대·이동·원래 확인 순서/스크롤 보존');
  assert.deepEqual(violations, [], '허용 범위 밖 요청이 있었습니다.');
} catch (error) { report.errors.push(error.message); }
finally {
  if (cdp) {
    for (const requestId of held.splice(0)) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
    await cdp.send('Browser.close').catch(() => {});
    cdp.ws.close();
  }
  if (edge && !exited) {
    for (let i = 0; i < 20 && !exited; i++) await sleep(100);
    if (!exited) edge.kill(); // 자신이 시작한 PID만 대상. 이름 기반 종료 금지.
    for (let i = 0; i < 20 && !exited; i++) await sleep(100);
  }
  const rel = relative(resolve(tmpdir()), resolve(runDir));
  assert(!isAbsolute(rel) && !rel.startsWith('..') && rel.startsWith('moa-f9-edge-'), '프로필 정리 경로가 임시 작업 범위 밖입니다.');
  if (!edge || exited) {
    try { rmSync(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch { report.errors.push(`임시 Edge 프로필 정리 필요: ${profile}`); }
  } else report.errors.push(`시작한 Edge 종료 미확인: PID ${edge.pid}, 프로필 ${profile}`);
  report.requests = mutations;
  report.session_requests = sessionRequests;
  report.violations = violations;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, checks: report.checks, errors: report.errors, manual: report.manual }, null, 2));
  if (report.errors.length || report.checks.some((check) => ['실패', '준비 부족'].includes(check.result))) process.exitCode = 1;
}
