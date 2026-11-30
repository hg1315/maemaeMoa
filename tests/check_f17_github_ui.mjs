// F17 등록 화면 점검(Claude 검증). 기준: 계약 F16 730행(main 5685b1d: 미등록 단추 '등록'), F17 "API"(게시자 표시, author_kind).
//   앱 "게시자: 매매모아 GitHub 앱(봇)", 사용자 "게시자: 서버에 설정된 GitHub 개인 계정(계정 이름이 공개됩니다)".
// 실제 F16·F17 API를 그대로 쓰고 GitHub만 백엔드의 TEMP fixture(f17_ui_fixture.py, 가짜 GitHub)로 바꾼다. 응답을 브라우저에서 만들지 않는다.
// 실행(총괄 UI 슬롯 배정 뒤에만):
//   $env:MOA_TEST_ROOT='<후보 트리>'; $env:MOA_TEST_PYTHON='<f17-test python>'; node tests/check_f17_github_ui.mjs app|token
//   fixture 경로는 MOA_F17_FIXTURE(기본: 백엔드 scratchpad의 f17_ui_fixture.py). 8772(MOA_F17_UI_PORT, 8771~8779)와 헤드리스 Edge를
//   스스로 띄우고 끝나면 서버·Edge·자료·프로필과 이번 실행이 TEMP에 남긴 fixture 폴더를 지운다. 결과는 TEMP moa-f17ui-results-*.
// 합성 자료만: 계정 1, 원문 표지(sentinel)를 넣은 제보 1. 미리보기까지만 하고 게시하지 않는다(게시 흐름은 f16happy가 본다).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MODE = process.argv[2];
assert(['app', 'token'].includes(MODE), '사용: node tests/check_f17_github_ui.mjs app|token');
const ROOT = process.env.MOA_TEST_ROOT && resolve(process.env.MOA_TEST_ROOT);
assert(ROOT && existsSync(join(ROOT, 'app', 'github_app.py')), 'MOA_TEST_ROOT에 F17 후보 트리를 주세요.');
const PYTHON = process.env.MOA_TEST_PYTHON || 'D:\\project\\maemae-moa-venvs\\f17-test\\Scripts\\python.exe';
const FIXTURE = process.env.MOA_F17_FIXTURE ||
  'C:\\Users\\hg131\\AppData\\Local\\Temp\\claude\\7f8499a22c00c7dd\\9518cb8e-a615-4800-b61e-3083854a0225\\scratchpad\\f17-ui\\f17_ui_fixture.py';
assert(existsSync(PYTHON) && existsSync(FIXTURE), 'f17-test python과 fixture가 필요합니다.');
const PORT = Number(process.env.MOA_F17_UI_PORT || 8772);
assert(PORT >= 8771 && PORT <= 8779, '시험 포트는 8771~8779만 씁니다(8765·8780 금지).');
const BASE = `http://127.0.0.1:${PORT}`;
const REPO = 'moa-synthetic/issues-sandbox';      // fixture의 가짜 저장소(tests/test_f16_github.py REPO_NAME)
const EXPECT = {
  app: { line: /게시자\s*:?\s*매매모아 GitHub 앱\(봇\)/, other: /개인 계정/, kind: 'app' },
  token: { line: /게시자\s*:?\s*서버에 설정된 GitHub 개인 계정\(계정 이름이 공개됩니다\)/, other: /GitHub 앱\(봇/, kind: 'user' },
}[MODE];
const edgePath = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => existsSync(p));
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');

const tag = randomBytes(4).toString('hex');
const SENT = `F17SENT${tag}`;
const ORIGINAL = { title: `${SENT}-TITLE`, body: `${SENT}-BODY`, route: `#/${SENT}-route` };
const PUBLIC = { title: 'F17 공개 제목 게시자 확인', summary: 'F17 공개 기술 요약: 합성 데이터로 게시자 줄을 본다' };
const LEFTOVER = /^(moa-tests-|moa-f17-ui-default-import-|moa-f17-ui-key-)/;
const beforeTemp = new Set(readdirSync(tmpdir()).filter((n) => LEFTOVER.test(n)));
const run = mkdtempSync(join(tmpdir(), 'moa-f17ui-run-'));
const profile = mkdtempSync(join(tmpdir(), 'moa-f17ui-edge-'));
const output = mkdtempSync(join(tmpdir(), `moa-f17ui-results-${MODE}-`));
const fakeLog = join(run, 'calls.jsonl');
const report = { spec: '계약 F16 730행·F17 API 게시자', mode: MODE, root: ROOT, base: BASE, checks: [], console: [], external: [], notes: [], output };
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
const posts = [];
async function check(name, fn) {
  try { await fn(); report.checks.push({ name, result: '통과' }); }
  catch (e) {
    report.checks.push({ name, result: '실패', reason: e.message });
    try { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `fail-${report.checks.length}.png`), Buffer.from(data, 'base64')); } catch { /* 무시 */ }
  }
}
async function snap(name) { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, `${name}.png`), Buffer.from(data, 'base64')); }
const api = (method, path, body) => cdp.eval(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ''}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);

// ---- 페이지 안 함수(공개 DOM·글자만) ----
function detailState() {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert],[hidden]'); };
  const buttons = [...document.querySelectorAll('button')].filter(vis).map((b) => b.textContent.replace(/\s+/g, ' ').trim());
  return { buttons, open: !!document.querySelector('dialog[open]') };
}
function sheetState() {
  const d = [...document.querySelectorAll('dialog[open]')].pop();
  if (!d) return null;
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden]'); };
  const labelled = d.getAttribute('aria-labelledby') && document.getElementById(d.getAttribute('aria-labelledby'));
  const heading = labelled || [...d.querySelectorAll('h1,h2,h3,[role=heading]')].find(vis);
  const text = d.innerText.replace(/[ \t]+/g, ' ');
  const wide = [...d.querySelectorAll('*')].filter(vis).filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
    .slice(0, 5).map((e) => `${e.tagName.toLowerCase()} ${(e.textContent || '').trim().slice(0, 20)}`);
  const ready = [...d.querySelectorAll('button')].some((b) => vis(b) && b.textContent.includes('GitHub에 게시'));
  return { title: heading ? heading.textContent.replace(/\s+/g, ' ').trim() : null, ariaName: d.getAttribute('aria-label'), text,
    flat: text.replace(/\s+/g, ' '), wide, ready, overflowX: document.documentElement.scrollWidth - innerWidth, innerWidth };
}

try {
  assert(!(await portOpen()), `포트 ${PORT}가 이미 쓰이고 있습니다.`);
  const env = { ...process.env, MOA_FIXTURE_TREE: ROOT, MOA_FIXTURE_GITHUB_MODE: MODE, MOA_DATA_DIR: join(run, 'data'),
    MOA_FAKE_GITHUB_LOG: fakeLog, MOA_FIXTURE_SENTINEL: SENT, MOA_FIXTURE_PORT: String(PORT), MOA_OCR: 'off', PYTHONIOENCODING: 'utf-8' };
  let serverOut = '';
  server = spawn(PYTHON, [FIXTURE], { cwd: run, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { serverOut += d; }); server.stderr.on('data', (d) => { serverOut += d; });
  server.on('exit', () => { serverExited = true; });
  await until(portOpen, 'fixture 서버 시작 실패', 40000).catch((e) => { throw new Error(`${e.message}: ${serverOut.slice(-400)}`); });
  report.notes.push(serverOut.split('\n').filter((l) => /트리|방식/.test(l)).join(' ').trim());

  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--lang=ko-KR', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  edge.on('exit', () => { edgeExited = true; });
  const cdpPort = await until(() => { const f = join(profile, 'DevToolsActivePort'); return existsSync(f) && Number(readFileSync(f, 'utf8').split('\n')[0]); }, 'Edge CDP 포트 없음', 15000);
  const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  cdp = new CDP(ws);
  for (const d of ['Page', 'Runtime', 'Log', 'Network']) await cdp.send(`${d}.enable`);
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== BASE) { report.external.push(url.origin); cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); return; }
    if (request.method === 'POST' && /\/github(\/|$)/.test(url.pathname)) posts.push({ path: url.pathname, body: request.postData || '' });
    cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  cdp.on('Page.javascriptDialogOpening', () => { report.notes.push('브라우저 대화 상자를 받아들임'); cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });
  cdp.on('Runtime.exceptionThrown', (p) => report.console.push(`예외: ${p.exceptionDetails?.exception?.description?.slice(0, 160) || p.exceptionDetails?.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => ['error', 'assert'].includes(p.type) && report.console.push(`console.${p.type}: ${String(p.args?.[0]?.value ?? '').slice(0, 160)}`));
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (entry.level !== 'error') return;
    if (/icon from the Manifest/i.test(entry.text)) { report.notes.push('제외한 콘솔(manifest 아이콘)'); return; }
    report.console.push(`로그(${entry.source}): ${entry.text.slice(0, 160)}`);
  });

  // ---- 합성 계정(무작위 비밀번호, 기록 안 함)과 원문 표지가 든 합성 제보 ----
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval(`document.readyState==='complete'`), '첫 페이지 로드 실패');
  assert.equal((await api('POST', '/api/auth/setup', { username: `f17ui-${tag}`, password: randomBytes(12).toString('hex') })).status, 200, '합성 계정 실패');
  const created = await api('POST', '/api/issues', { kind: 'bug', title: ORIGINAL.title, body: ORIGINAL.body, asset_id: null,
    context: { route: ORIGINAL.route, viewport: '390x844', user_agent: 'f17-ui-synthetic', theme: 'dark' } });
  assert.equal(created.status, 200, '합성 제보 실패');
  const issueId = created.body.id;

  await check(`연동 상태: ready·author_kind ${EXPECT.kind}`, async () => {
    const r = await api('GET', '/api/integrations/github');
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.available, r.body.reason, r.body.author_kind, r.body.repository], [true, 'ready', EXPECT.kind, REPO], JSON.stringify(r.body));
  });

  for (const [width, height] of [[390, 844], [360, 740]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
    await check(`${width}px: 미등록 단추 '등록'(옛 이름 없음)`, async () => {
      await cdp.send('Page.navigate', { url: `${BASE}/?w=${width}#/issues/${issueId}` });
      const s = await until(async () => { const v = await cdp.call(detailState); return v.buttons.includes('등록') ? v : null; }, `제보 상세에 '등록' 단추가 없음`);
      assert(!s.buttons.some((b) => b.includes('GitHub에 등록')), `옛 단추 이름: ${JSON.stringify(s.buttons)}`);
    });
    await check(`${width}px: 시트 제목 '등록', 저장소·공개 범위 안내`, async () => {
      await cdp.eval(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s+/g,' ').trim()==='등록'&&b.getBoundingClientRect().width>0);b.focus();b.click();return true})()`);
      const s = await until(() => cdp.call(sheetState), '등록 시트가 열리지 않음');
      report.notes.push(`${width}px 시트 제목: ${JSON.stringify(s.title)}, 첫 줄: ${JSON.stringify(s.text.split('\n').filter(Boolean).slice(0, 3))}`);
      assert.equal(s.title, '등록', `시트 제목 ${JSON.stringify(s.title)}`);
      assert(s.flat.includes(REPO), '시트에 저장소가 없음');
      assert(s.flat.includes('공개 저장소'), '시트에 공개 범위(공개 저장소)가 없음');
    });
    await check(`${width}px: 미리보기 게시자 줄(${MODE})`, async () => {
      await cdp.call((pub) => {
        const d = [...document.querySelectorAll('dialog[open]')].pop();
        const set = (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
        set(d.querySelector('input'), pub.title); set(d.querySelector('textarea'), pub.summary);
        const all = [...d.querySelectorAll('button')];
        (all.find((b) => b.textContent.trim() === '미리보기') || all.find((b) => b.textContent.includes('미리보기'))).click();
        return true;
      }, PUBLIC);
      const s = await until(async () => { const v = await cdp.call(sheetState); return v && v.ready ? v : null; }, '미리보기가 끝나지 않음', 15000);
      await pause(300);
      await snap(`preview-${MODE}-${width}`);
      const line = (s.flat.match(/게시자[^\n]{0,60}/) || [null])[0];
      report.notes.push(`${width}px 게시자 줄: ${JSON.stringify(line)}`);
      assert(EXPECT.line.test(s.flat), `게시자 줄이 계약 문구와 다름: ${JSON.stringify(line)}`);
      assert(!EXPECT.other.test(s.flat), '다른 방식의 게시자 문구가 함께 보임');
      assert(s.flat.includes(REPO) && s.flat.includes('공개 저장소'), '미리보기 단계에서 저장소·공개 범위 안내가 사라짐');
      assert(!s.flat.includes(SENT), '미리보기에 원문 표지');
      assert(s.overflowX <= 0 && s.wide.length === 0, `${width}px 가로 넘침 ${s.overflowX}px ${JSON.stringify(s.wide)}`);
    });
  }

  await check('가짜 GitHub: 게시하지 않았으므로 생성 0, 원문 표지 미전송, API 밖 출처 0', async () => {
    const stats = JSON.parse(readFileSync(join(run, 'stats.json'), 'utf8'));
    report.notes.push(`fixture 통계: ${JSON.stringify(stats)}`);
    assert.equal(stats.mode, MODE);
    assert.deepEqual([stats.creates, stats.sentinel_sent, stats.non_api_origin], [0, false, 0], JSON.stringify(stats));
    const lines = readFileSync(fakeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert(!lines.some((x) => JSON.stringify(x).includes(SENT)), '가짜 GitHub 기록에 원문 표지');
    assert(!lines.some((x) => /authorization|bearer|ghp_|ghs_/i.test(JSON.stringify(x))), '기록에 토큰·인증 머리글');
    if (MODE === 'app') {
      assert(!lines.some((x) => x.path === '/user'), '앱 방식이 GET /user를 불렀음');
      assert(lines.some((x) => x.path.endsWith('/access_tokens')), '앱 방식인데 설치 토큰 발급이 없음');
    }
  });
  await check('화면이 보낸 GitHub POST에 원문 표지 없음', async () => { assert(!posts.some((p) => p.body.includes(SENT)), JSON.stringify(posts.map((p) => p.path))); });
  await check('이 서버 밖으로 나간 요청 0', async () => { assert.deepEqual(report.external, []); });
  await check('콘솔 오류·예외 0', async () => { assert.deepEqual(report.console, []); });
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
  for (const dir of [profile, run]) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { report.notes.push(`정리 필요: ${dir}`); } }
  for (const name of readdirSync(tmpdir()).filter((n) => LEFTOVER.test(n) && !beforeTemp.has(n))) {
    try { rmSync(join(tmpdir(), name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); report.notes.push(`이번 실행이 남긴 TEMP 정리: ${name.replace(/-[^-]+$/, '-*')}`); }
    catch { report.notes.push(`정리 필요: ${name}`); }
  }
  const failed = report.checks.filter((c) => c.result !== '통과').length;
  report.summary = `${report.checks.length - failed}개 통과, ${failed}개 실패`;
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (failed || !report.server_stopped) process.exitCode = 1;
}
