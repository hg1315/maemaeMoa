// F14 종목 기간 선택 화면 확인(Claude 검증). 계약 F14(7e633d2)와 "종목 지도 › 화면"만 기준으로 한다.
// 순서 오늘/이번 달/올해/누적, 기본 누적, 각 기간의 실제 요청 from/to(서울 날짜), period=3m → 누적, 크기·색 기준 유지,
// 종목 이동, 홈·거래 내역의 기존 선택지 유지, 서비스 워커 캐시 이름. 앱 구현은 보지 않고 공개 DOM·네트워크만 쓴다.
// 실행 슬롯에서만: node tests/check_f14_periods.mjs <Git 밖 manifest.json> --run   (쓰기는 합성 로그인 1회만)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

assert(process.argv.length === 4 && process.argv[3] === '--run', '실행 슬롯 필요: node tests/check_f14_periods.mjs <합성 manifest.json> --run');
const manifest = JSON.parse(readFileSync(resolve(process.argv[2]), 'utf8'));
assert(manifest.synthetic === true, '합성 fixture만 허용합니다.');
const origin = new URL(manifest.base);
assert(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && /^877[1-9]$/.test(origin.port), '별도 127.0.0.1:8771~8779 시험 출처가 필요합니다.');
const BASE = origin.origin;
assert(manifest.account?.username?.startsWith('f12-test'), '합성 시험 계정이 필요합니다.');
const edgePath = [process.env.MOA_TEST_EDGE, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');
const EXPECTED_SW = process.env.MOA_EXPECTED_SW || 'moa-shell-v20';   // 총괄 배정: 0.9.0, 서비스 워커 v20

const work = mkdtempSync(join(tmpdir(), 'moa-f14-edge-'));
const profile = join(work, 'profile');
const output = mkdtempSync(join(tmpdir(), 'moa-f14-ui-results-'));
const report = { contract: '7e633d2', base: BASE, status: '실행 중', checks: [], errors: [], requests: [], blocked_writes: [], notes: [], output };
const notes = report.notes;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 9000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { const value = await action(); if (value) return value; await pause(80); }
  throw new Error(message);
}
const seoul = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(date);
function expectedRange(label, today) {
  const [y, m] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return { 오늘: { from: today, to: today }, '이번 달': { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}` },
    올해: { from: `${y}-01-01`, to: `${y}-12-31` }, 누적: { from: null, to: null } }[label];
}

let next = 0, ws, edge, exited = false;
const pending = new Map(), listeners = {};
const send = (method, params = {}) => new Promise((ok, fail) => {
  const id = ++next; const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP 시간 초과: ${method}`)); }, 12000);
  pending.set(id, (e) => { clearTimeout(timer); if (e.error) fail(new Error(`CDP 오류: ${method}`)); else ok(e.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  assert(!r.exceptionDetails, '페이지 평가 실패'); return r.result.value;
}
async function callOn(node, fn, args = []) {
  const { object } = await send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
  try {
    const r = await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
    assert(!r.exceptionDetails, '공개 DOM 조회 실패'); return r.result.value;
  } finally { await send('Runtime.releaseObject', { objectId: object.objectId }); }
}
async function nodes(roles, pattern) {
  const all = (await send('Accessibility.getFullAXTree')).nodes;
  return all.filter((n) => !n.ignored && n.backendDOMNodeId && roles.includes(n.role?.value) && pattern.test(n.name?.value || ''));
}
async function one(roles, pattern) {
  const found = await until(async () => { const list = await nodes(roles, pattern); return list.length ? list : null; }, `접근성 요소 없음: ${pattern}`);
  assert.equal(found.length, 1, `접근성 요소 모호: ${pattern}`); return found[0];
}
async function check(label, action) {
  try { await action(); report.checks.push({ name: label, result: '통과' }); }
  catch (error) {
    report.checks.push({ name: label, result: '실패', reason: error.message });
    try { const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `failure-${report.checks.length}.png`), Buffer.from(data, 'base64')); } catch { /* 화면 없음 */ }
  }
}
const mapRequests = () => report.requests.filter((r) => r.path === '/api/instruments/map');
async function go(hash) {
  await send('Page.navigate', { url: `${BASE}/${hash}` });
  await until(() => evaluate('document.readyState==="complete"'), '페이지 로드 실패');
}
async function reloadPage() {
  const before = await evaluate('performance.timeOrigin');
  await send('Page.reload', { ignoreCache: true });
  await until(async () => { try { return (await evaluate('performance.timeOrigin')) !== before && await evaluate('document.readyState==="complete"'); } catch { return false; } }, '다시 읽기 미완료', 15000);
}
// 공개 <select>(접근성 combobox)의 선택지 글과 고른 것. 고를 때는 그 글의 선택지를 고르고 input·change를 보낸다.
async function selectState(label) {
  const node = await one(['combobox'], new RegExp(`^${label}$`));
  return callOn(node, 'function(){return {options:[...this.options].map(o=>o.textContent.trim()),selected:this.selectedOptions[0]?.textContent.trim()};}');
}
async function choose(label, option) {
  const node = await one(['combobox'], new RegExp(`^${label}$`));
  const ok = await callOn(node, `function(text){const i=[...this.options].findIndex(o=>o.textContent.trim()===text);if(i<0)return false;
    this.selectedIndex=i;this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));return true;}`, [option]);
  assert(ok, `${label}에 ${option} 선택지가 없음`);
}
async function openMap() {
  await go('#/instruments'); await reloadPage();
  const link = await one(['link'], /^지도$/);
  await callOn(link, 'function(){this.click();}');
  await one(['combobox'], /^기간$/);
}
async function lastMapRequestAfter(count, label) {
  const request = await until(() => mapRequests().length > count && mapRequests().at(-1), `${label}: 종목 지도 요청이 없음`);
  const params = new URL(request.url).searchParams;
  return { from: params.get('from'), to: params.get('to') };
}

try {
  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  edge.on('exit', () => { exited = true; }); edge.on('error', () => { exited = true; });
  const port = await until(() => { const f = join(profile, 'DevToolsActivePort'); return existsSync(f) && Number(readFileSync(f, 'utf8').split('\n')[0]); }, 'Edge CDP 포트 조회 실패', 12000);
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  ws.addEventListener('message', ({ data }) => { const e = JSON.parse(data); if (e.id) { pending.get(e.id)?.(e); pending.delete(e.id); } else (listeners[e.method] || []).forEach((f) => Promise.resolve().then(() => f(e.params)).catch(() => {})); });
  let loginAllowed = false;
  listeners['Network.requestWillBeSent'] = [({ request }) => {
    const u = new URL(request.url);
    if (u.origin === BASE && u.pathname.startsWith('/api/instruments')) report.requests.push({ method: request.method, path: u.pathname, url: request.url });
  }];
  listeners['Fetch.requestPaused'] = [async ({ requestId, request }) => {
    const u = new URL(request.url);
    if (u.origin !== BASE || (!['GET', 'HEAD'].includes(request.method) && !(loginAllowed && u.pathname === '/api/auth/login'))) {
      report.blocked_writes.push(`${request.method} ${u.origin === BASE ? u.pathname : '(외부)'}`);
      await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return;
    }
    await send('Fetch.continueRequest', { requestId });
  }];
  await send('Page.enable'); await send('Runtime.enable'); await send('Accessibility.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await go('');
  loginAllowed = true;
  const status = await evaluate(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(manifest.account)})}).then(r=>r.status)`);
  loginAllowed = false;
  assert.equal(status, 200, '합성 시험 계정 로그인 실패');

  await check('지도 기간 선택지: 오늘/이번 달/올해/누적 순서, 기본 누적, 첫 요청은 날짜 제한 없음', async () => {
    await openMap();
    const state = await selectState('기간');
    assert.deepEqual(state.options, ['오늘', '이번 달', '올해', '누적'], '기간 선택지·순서');
    assert.equal(state.selected, '누적', '기본 기간');
    const first = await lastMapRequestAfter(0, '처음 열기');
    assert.deepEqual(first, { from: null, to: null }, '누적은 날짜 제한을 보내지 않는다');
  });
  await check('각 기간의 실제 요청 from/to(서울 날짜)', async () => {
    for (const label of ['오늘', '이번 달', '올해', '누적']) {
      const today = seoul();
      const count = mapRequests().length;
      await choose('기간', label);
      let actual;
      try { actual = await lastMapRequestAfter(count, label); }
      catch (error) {
        // 새 요청이 없으면 앱이 이미 받은 그 기간의 결과를 다시 쓴 것이다. 앞서 같은 기간을 연 요청의 날짜 조건으로 판정한다.
        const earlier = mapRequests().map((r) => new URL(r.url).searchParams).map((p) => ({ from: p.get('from'), to: p.get('to') }))
          .filter((r) => JSON.stringify(r) === JSON.stringify(expectedRange(label, today)));
        if (!earlier.length) throw error;
        actual = earlier.at(-1);
        notes.push(`${label}: 다시 고를 때 새 요청 없음(앞서 받은 결과 재사용으로 봄)`);
      }
      const expected = expectedRange(label, today);
      if (seoul() !== today) { report.errors.push(`${label}: 확인 중 서울 날짜가 바뀌어 다시 돌려야 함`); continue; }
      assert.deepEqual(actual, expected, `${label} 요청 기간`);
      assert.equal((await selectState('기간')).selected, label, `${label}가 선택돼 보이지 않음`);
    }
  });
  await check('기간을 바꿔도 크기·색 기준 유지', async () => {
    const size = await selectState('크기 기준'); const color = await selectState('색 기준');
    assert.deepEqual(size.options, ['보유 원가', '매수 금액', '거래 수'], '크기 기준 선택지');
    assert.deepEqual(color.options, ['실현 수익률', '실현손익'], '색 기준 선택지');
    await choose('크기 기준', '거래 수'); await choose('색 기준', '실현손익');
    for (const label of ['오늘', '올해', '누적']) {
      await choose('기간', label); await pause(300);
      assert.equal((await selectState('크기 기준')).selected, '거래 수', `${label}로 바꾼 뒤 크기 기준이 바뀜`);
      assert.equal((await selectState('색 기준')).selected, '실현손익', `${label}로 바꾼 뒤 색 기준이 바뀜`);
    }
  });
  await check('예전 period=3m 링크는 누적으로', async () => {
    await go('#/instruments');
    const count = mapRequests().length;
    await go('#/instruments?view=map&period=3m'); await reloadPage();
    await one(['combobox'], /^기간$/);
    assert.equal((await selectState('기간')).selected, '누적', 'period=3m가 누적이 아님');
    const actual = await lastMapRequestAfter(count, 'period=3m');
    assert.deepEqual(actual, { from: null, to: null }, 'period=3m인데 날짜 제한을 보냄');
  });
  await check('지도 칸을 누르면 그 종목 화면으로', async () => {
    await openMap();
    const tile = await one(['link'], /^F12 합성 거래종목,/);
    // 지도를 연 직후에는 칸이 자리를 잡는 중이라, 그때 누르면 초점만 가서 상세가 열렸다. 움직임이 끝난 뒤 한 번만 누른다.
    await until(() => evaluate('document.getAnimations().every(a=>a.playState!=="running")'), '지도 전환 미종료'); await pause(300);
    const before = await evaluate('location.hash');
    // 지도 칸은 SVG 링크라 click()이 없다. 칸 가운데를 실제 마우스로 누른다.
    const point = await callOn(tile, 'function(){this.scrollIntoView({block:"center"});const r=this.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    await until(async () => (await evaluate('location.hash')) !== before && (await evaluate('location.hash')).startsWith('#/instruments/') &&
      (await nodes(['heading'], /^F12 합성 거래종목$/)).length > 0, '한 번 눌러 종목 화면으로 가지 않음');
  });
  await check('홈·거래 내역의 기존 기간 선택지는 그대로', async () => {
    await go('#/home'); await reloadPage();
    const home = await until(async () => { const l = await nodes(['link', 'button'], /^(전체|이번 달|최근 3개월|올해|오늘|누적)$/); return l.length >= 4 ? l : null; }, '홈 기간 선택지 없음');
    assert.deepEqual(home.map((n) => n.name.value), ['전체', '이번 달', '최근 3개월', '올해'], '홈 기간 선택지');
    await go('#/trades'); await reloadPage();
    const trades = await until(async () => { const l = await nodes(['button', 'link'], /^(전체|이번 달|최근 3개월|올해|오늘|누적)$/); return l.length >= 4 ? l : null; }, '거래 내역 기간 선택지 없음');
    assert.deepEqual(trades.map((n) => n.name.value), ['전체', '이번 달', '최근 3개월', '올해'], '거래 내역 기간 선택지');
  });
  await check(`서비스 워커 캐시 이름 ${EXPECTED_SW}`, async () => {
    const text = await evaluate("fetch('/sw.js',{cache:'no-store'}).then(r=>r.text())");
    assert(text.includes(EXPECTED_SW), '서비스 워커 캐시 이름이 새 릴리스 값이 아님');
  });
  assert.deepEqual(report.blocked_writes, [], '열지 않은 쓰기 요청');
  const failed = report.checks.filter((c) => c.result !== '통과');
  report.status = failed.length ? `실패 ${failed.length}개` : 'F14 자동 확인 통과';
  if (failed.length) process.exitCode = 1;
} catch (error) { report.status = '중단'; report.errors.push(error.message); process.exitCode = 1; }
finally {
  try { await send('Browser.close'); } catch { /* 이미 닫힘 */ }
  try { ws?.close(); } catch { /* 없음 */ }
  for (let i = 0; i < 30 && edge && !exited; i++) await pause(100);
  if (edge && !exited) edge.kill();
  await pause(300);
  const within = relative(resolve(tmpdir()), resolve(work));
  assert(!isAbsolute(within) && !within.startsWith('..') && within.startsWith('moa-f14-edge-'), '임시 프로필 정리 범위 불일치');
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.errors.push('Edge 임시 프로필 정리 필요'); }
  report.requests = report.requests.map((r) => `${r.method} ${r.path}${new URL(r.url).search}`);
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, output, checks: report.checks, errors: report.errors, notes: report.notes, blocked_writes: report.blocked_writes }, null, 2));
}
