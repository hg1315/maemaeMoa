// F12 독립 UI 드라이버: 계약 9082614. 앱 구현·전용 CSS/내부 상태를 참조하지 않는다.
// 정적 검사: node --check tests/check_calendar_zoom.mjs
// 실행 슬롯 배정 후에만: node tests/check_calendar_zoom.mjs <Git 밖 manifest.json> --run
// backend의 새 합성 fixture 서버가 필요하다. 서버 시작/seed/앱 데이터 쓰기 없음.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const spec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'f12_calendar_fixture.json'), 'utf8'));
assert(process.argv.length === 4 && process.argv[3] === '--run',
  '실행 슬롯 필요: node tests/check_calendar_zoom.mjs <합성 manifest.json> --run');
const manifest = JSON.parse(readFileSync(resolve(process.argv[2]), 'utf8'));
assert(manifest.synthetic === true && manifest.fixture_id === spec.fixture_id, '새 F12 합성 fixture만 허용합니다.');
const origin = new URL(manifest.base);
assert(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' &&
  /^877[1-9]$/.test(origin.port) && origin.pathname === '/' && !origin.username && !origin.password && !origin.search && !origin.hash,
  '별도 127.0.0.1:8771~8779 시험 출처가 필요합니다.');
const BASE = origin.origin;
assert(manifest.account?.username?.startsWith('f12-test') && typeof manifest.account.password === 'string', '합성 시험 계정이 필요합니다.');
for (const group of ['assets', 'trades']) {
  assert.equal(manifest[group]?.length, spec[group].length, 'manifest fixture 개수 불일치');
  assert.equal(new Set(manifest[group].map((x) => x.id)).size, spec[group].length, 'fixture ID 중복');
  for (const expected of spec[group]) {
    const item = manifest[group].filter((x) => x.case === expected.case);
    assert(item.length === 1 && /^[a-f0-9-]{36}$/i.test(item[0].id), 'manifest case/ID 불일치');
  }
}
const edgePath = [process.env.MOA_TEST_EDGE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => p && existsSync(p));
assert(edgePath && typeof WebSocket === 'function', 'Edge와 Node 내장 WebSocket이 필요합니다.');
const work = mkdtempSync(join(tmpdir(), 'moa-f12-edge-'));
const profile = join(work, 'profile');
const output = mkdtempSync(join(tmpdir(), 'moa-f12-ui-results-'));
const report = { contract: spec.contract_commit, fixture_id: spec.fixture_id, base: BASE,
  status: '실행 중', checks: [], errors: [], blocked_writes: [], manual: spec.manual_cases, output };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, message, timeout = 9000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { const value = await action(); if (value) return value; await pause(80); }
  throw new Error(message);
}
class CDP {
  constructor(socket) {
    this.ws = socket; this.next = 0; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener('message', ({ data }) => {
      const event = JSON.parse(data);
      if (event.id) {
        const pending = this.pending.get(event.id); if (!pending) return;
        this.pending.delete(event.id); clearTimeout(pending.timer);
        if (event.error) pending.reject(new Error(`CDP 오류: ${event.error.code}`)); else pending.resolve(event.result);
      } else for (const callback of this.listeners.get(event.method) || []) {
        Promise.resolve().then(() => callback(event.params)).catch(() => report.errors.push('CDP 이벤트 처리 실패'));
      }
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('CDP 연결 종료')); }
      this.pending.clear();
    });
  }
  on(method, callback) { const list = this.listeners.get(method) || []; list.push(callback); this.listeners.set(method, list); }
  send(method, params = {}) {
    return new Promise((resolveCall, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP 시간 초과: ${method}`)); }, 12000);
      this.pending.set(id, { resolve: resolveCall, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert(!result.exceptionDetails, '페이지 평가 실패(본문·계정은 기록하지 않습니다.)'); return result.result.value;
  }
  async call(node, fn) {
    const { object } = await this.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
    try {
      const result = await this.send('Runtime.callFunctionOn', { objectId: object.objectId,
        functionDeclaration: fn, awaitPromise: true, returnByValue: true });
      assert(!result.exceptionDetails, '공개 DOM 조회 실패'); return result.result.value;
    } finally { await this.send('Runtime.releaseObject', { objectId: object.objectId }); }
  }
}
let edge, cdp, exited = false, loginAllowed = false, fault = null;
const held = new Set();
const name = (n) => n.name?.value || '';
const controlRoles = ['button', 'tab', 'radio'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function matches(roles, pattern) {
  const all = (await cdp.send('Accessibility.getFullAXTree')).nodes;
  const result = [];
  for (const node of all) if (!node.ignored && node.backendDOMNodeId && roles.includes(node.role?.value) && pattern.test(name(node))) {
    if (await cdp.call(node, `function(){const r=this.getBoundingClientRect(),s=getComputedStyle(this);
      return r.width>0&&r.height>0&&s.visibility!=='hidden'&&!this.closest('[inert],[aria-hidden="true"]');}`)) result.push(node);
  }
  return result;
}
async function find(roles, pattern, required = true) {
  const nodes = await matches(roles, pattern);
  assert(nodes.length <= 1, `접근성 요소 모호: ${pattern}`);
  if (required) assert(nodes.length === 1, `접근성 요소 없음: ${pattern}`);
  return nodes[0];
}
async function key(value, code, vk, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: value, code, windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk, modifiers, ...(value === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code, windowsVirtualKeyCode: vk, modifiers });
}
async function press(node, keyboard = false) {
  await cdp.call(node, 'function(){this.scrollIntoView({block:"center",behavior:"instant"});this.focus();}');
  if (keyboard) return key('Enter', 'Enter', 13);
  const point = await cdp.call(node, `function(){const r=this.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
}
async function settle() {
  await cdp.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await until(() => cdp.eval('document.getAnimations().every(a=>a.playState!=="running"||a.effect?.getTiming().iterations===Infinity)'), '전환 애니메이션 미종료');
}
// 바인딩 정정(Claude 검증 2026-11-29): Page.reload는 기다리지 않고 돌아오므로, 바로 뒤의 hash만 다른 Page.navigate가
// 예전(로그인 전) 문서에서 같은 문서 이동으로 처리돼 로그인 화면이 남았다. 새 문서가 다 읽힐 때까지 기다린다.
async function reload() {
  const origin = async () => { try { return await cdp.eval('performance.timeOrigin'); } catch { return null; } };
  const before = await origin();
  await cdp.send('Page.reload', { ignoreCache: true });
  await until(async () => {
    const now = await origin();
    if (now === null || now === before) return false;
    try { return await cdp.eval('document.readyState==="complete"'); } catch { return false; }
  }, '다시 읽기 미완료', 15000);
}
async function navigate(path = '/#/calendar') {
  await cdp.send('Page.navigate', { url: new URL(path, BASE).href });
  await until(() => cdp.eval('document.readyState==="complete"'), '페이지 로드 실패');
  await until(() => find(controlRoles, /^일$/, false), '달력의 일/월/년 전환 없음'); await settle();
}
async function screenshot(file) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, `${file}.png`), Buffer.from(data, 'base64'));
}
async function api(path) {
  return cdp.eval(`fetch(${JSON.stringify(path)}).then(async r=>{if(!r.ok)throw Error('시험 API 조회 실패');return r.json();})`);
}
async function readState() {
  const photos = await api('/api/assets?limit=200'), trades = await api('/api/trades?limit=500');
  return { photos, trades };
}
async function check(label, action) {
  const began = performance.now();
  try { await action(); report.checks.push({ name: label, result: '통과', ms: Math.round(performance.now() - began) }); }
  catch (error) {
    report.checks.push({ name: label, result: '실패', reason: error.message });
    await screenshot(`failure-${report.checks.length}`).catch(() => {});
    throw error; // 선행 상태가 깨진 뒤 후속 검사를 통과로 보고하지 않는다.
  }
}
function overview(row) { return Object.fromEntries(spec.overview_fields.map((field, i) => [field, row[i]])); }
async function preflight() {
  const state = await readState();
  for (const [group, page] of [['assets', state.photos], ['trades', state.trades]]) {
    assert.equal(page.total, spec[group].length, `준비 부족: ${group} 전체 개수`);
    for (const expected of spec[group]) {
      const id = manifest[group].find((item) => item.case === expected.case).id;
      const item = page.items.find((candidate) => candidate.id === id); assert(item, `준비 부족: ${expected.case}`);
      for (const [field, value] of Object.entries(expected)) if (field !== 'case')
        assert.deepEqual(item[field], value, `준비 부족: ${expected.case}.${field}`);
    }
  }
  for (const basis of ['record', 'upload']) {
    assert.deepEqual((await api(`/api/calendar/months?year=2026&date_basis=${basis}`)).months,
      spec.months_2026[basis], `API/fixture 불일치: ${basis} 월별 기대값`);
  }
  for (const [path, expected, unit, year] of [
    ['/api/calendar/overview?unit=month&year=2026', spec.month_2026, 'month', 2026],
    ['/api/calendar/overview?unit=year', spec.years, 'year', null],
  ]) {
    const result = await api(path);
    assert.equal(result.unit, unit); assert.equal(result.year, year);
    assert.deepEqual(result.totals, overview(expected.totals), 'API/fixture totals 불일치');
    const periods = Object.keys(expected.items).sort(); if (unit === 'year') periods.reverse();
    assert.deepEqual(result.items, periods.map((period) => ({ period, ...overview(expected.items[period]) })), 'API/fixture items 불일치');
  }
  return state;
}
async function unit(value) { await press(await find(controlRoles, new RegExp(`^${value}$`))); await settle(); }
// 바인딩 정정(Claude 검증 2026-11-29): 기간 칸의 공개 이름은 "2026년, 기록 있음"·"2026년 5월, 기록 있음"처럼 명칭 뒤에 쉼표다.
// 예전 패턴은 공백도 받아 "2026년 월별 보기"·"2026년 11월 · 연도와 달 선택" 같은 다른 버튼까지 잡았다(모호).
const monthPattern = (year, month) => new RegExp(`^(?:${year}년\\s*)?${month}월(?:$|,)`);
const yearPattern = (year) => new RegExp(`^${year}년(?:$|,)`);
async function period(value, month = null) {
  return until(() => find(['button', 'link', 'gridcell'], month === null ? yearPattern(value) : monthPattern(value, month), false), '기간 칸 없음');
}
async function showYear(year) {
  await navigate(); await unit('년');
  for (let attempt = 0; attempt < 1100; attempt++) {
    // 바인딩 정정(Claude 검증 2026-11-29): 화면 크기·테마를 바꾼 직후에는 년 격자가 다시 그려지는 중이라 한 번만 보면
    // 칸이 10개 미만으로 보였다(PNG에는 10칸이 정상). 10칸이 다 보일 때까지 기다린 뒤 판단한다.
    const nodes = await until(async () => {
      const found = await matches(['button', 'link', 'gridcell'], /^[0-9]{4}년(?:$|,)/);
      return found.length === 10 && found;
    }, '10년 범위 식별 실패');
    const item = nodes.find((node) => yearPattern(year).test(name(node)));
    if (item) { await press(item); await settle(); return; }
    const years = nodes.map((n) => Number(name(n).match(/[0-9]{4}/)[0]));
    await press(await find(['button'], year < Math.min(...years) ? /이전/ : /다음/)); await settle();
  }
  throw new Error('연도 탐색 한도 초과');
}
async function openMonth(year, month) {
  await showYear(year); await press(await period(year, month)); await settle();
}
async function selectedDate(expected) {
  const [year, month, day] = expected.split('-').map(Number);
  const full = new RegExp(`${year}년\\s*${month}월\\s*${day}일|${escape(expected)}`);
  // 바인딩 정정(Claude 검증 2026-11-29): 빠른 연속 전환 뒤에는 일 보기가 다시 그려지는 중이라 한 번만 보면 선택이 0개로 보였다
  // (실패 PNG에는 기대한 날이 선택돼 있음). 기대한 날 하나만 선택될 때까지 기다리고, 끝내 아니면 같은 판정으로 실패한다.
  const count = async () => {
    const nodes = await matches(['button', 'gridcell'], full);
    const selected = [];
    for (const node of nodes) {
      const active = node.properties?.some((p) => ['selected', 'pressed', 'current'].includes(p.name) && p.value?.value === true) ||
        /선택됨|선택 중|현재 선택/.test(name(node)) || await cdp.call(node, 'function(){return this.matches("[aria-selected=true],[aria-pressed=true],[aria-current=date]");}');
      if (active) selected.push(node);
    }
    return selected.length;
  };
  let last = 0;
  try { await until(async () => (last = await count()) === 1, 'wait'); } catch { /* 아래에서 같은 판정으로 실패 */ }
  assert.equal(last, 1, `선택 날짜 불일치: ${expected}`);
}
async function summary(year, month = null) {
  const title = month === null ? `${year}년\\s*종합` : `${year}년\\s*${month}월\\s*종합`;
  const heading = await until(() => find(['heading'], new RegExp(`^${title}$`), false), '선택 기간 종합 제목 없음');
  const text = await cdp.call(heading, `function(){let e=this.parentElement;
    while(e&&e!==document.body){const t=e.innerText;if(/기록(?:한)?\\s*(?:사진|캡처)/.test(t)&&/업로드/.test(t))return t;e=e.parentElement;}return '';}`);
  assert(text, '선택 기간 요약의 공개 영역을 식별할 수 없습니다.');
  const row = month === null ? spec.years.items[String(year)] : spec.month_2026.items[`${year}-${String(month).padStart(2, '0')}`];
  const expected = row || [0, 0, 0, null, null, null, 0, 0];
  for (const [index, label] of [[0, '기록(?:한)?\\s*(?:사진|캡처)'], [1, '업로드(?:한)?\\s*(?:사진|캡처)'], [2, '(?:거래(?:\\s*수)?)'], [5, '실현손익']]) {
    const match = text.match(new RegExp(`${label}\\s*[:：]?\\s*([+−–—\\-]?[\\d,]+|—)`));
    assert(match, `요약 값 식별 실패: ${spec.overview_fields[index]}`);
    const actual = match[1] === '—' ? null : Number(match[1].replaceAll(',', '').replace('−', '-'));
    assert.equal(actual, expected[index], `선택 기간 ${spec.overview_fields[index]} 불일치`);
  }
}
async function grid(year, isYear = false, basis = 'record') {
  const values = isYear ? Array.from({ length: 10 }, (_, i) => Math.floor(year / 10) * 10 + i) : Array.from({ length: 12 }, (_, i) => i + 1);
  const cells = [];
  for (const value of values) {
    const recorded = isYear ? Boolean(spec.years.items[String(value)]?.[basis === 'record' ? 0 : 1] || spec.years.items[String(value)]?.[2]) :
      spec.months_2026[basis].some((m) => m.month === `${year}-${String(value).padStart(2, '0')}`);
    await until(async () => !/확인 중|불러오는 중/.test(name(await period(isYear ? value : year, isYear ? null : value))), '기록 조회 미종료');
    const current = await period(isYear ? value : year, isYear ? null : value);
    assert.equal(/(?:기록|자료|사진|거래)\s*있/.test(name(current)), recorded, '기간의 접근성 기록 표시 불일치');
    if (!recorded) assert.match(name(current), /(?:기록|자료|사진|거래)\s*없/, '빈 기간의 접근성 이름 없음');
    const data = await cdp.call(current, `function(){const r=this.getBoundingClientRect();let e=this;
      const green=[e,...e.querySelectorAll('*')].some(n=>{const c=getComputedStyle(n).backgroundColor.match(/[0-9.]+/g)?.map(Number);
        return c&&c[1]>c[0]+4&&c[1]>c[2]+4&&(c.length<4||c[3]>0);});
      return {x:Math.round(r.x),y:Math.round(r.y),w:r.width,h:r.height,text:this.innerText,green};}`);
    assert.match(data.text.trim(), isYear ? new RegExp(`^${value}년$`) : new RegExp(`^(?:${year}년\\s*)?${value}월$`), '칸 안에 명칭 외 종합 정보 노출');
    assert.equal(data.green, recorded, '기간의 초록 음영 불일치');
    assert(data.w >= 44 && data.h >= 44, '기간 칸 44px 미만'); cells.push(data);
  }
  assert.equal(new Set(cells.map((c) => c.x)).size, 3, '기간 격자 3열 아님');
  assert.equal(new Set(cells.map((c) => c.y)).size, 4, '기간 격자 4행 아님');
  for (let i = 1; i < cells.length; i++) assert(i % 3 ? cells[i].y === cells[i - 1].y && cells[i].x > cells[i - 1].x : cells[i].y > cells[i - 1].y, '기간 격자 읽기 순서 불일치');
  if (isYear) {
    const extra = await matches(['button', 'link', 'gridcell'], /^(?:[0-9]{4}년|다음 연도|이전 연도)(?:$|,)/);
    assert.equal(extra.length, 10, '년 격자의 빈 칸이 조작/초점 대상일 가능성');
  }
  return cells;
}
async function selection(year, month = null) {
  const node = await period(year, month);
  const accessible = /선택됨|선택 중|현재 선택/.test(name(node)) || node.properties?.some((p) =>
    ['selected', 'pressed', 'current'].includes(p.name) && p.value?.value === true);
  assert(accessible, '선택 기간의 접근성 선택 상태 없음');
  // 바인딩 정정(Claude 검증 2026-11-29): 테두리를 box-shadow 고리(어긋남·번짐 0, 퍼짐 > 0)로 그리는 것도 별도 테두리다.
  // 실제 화면은 선택 칸에만 "0px 0px 0px 2px inset" 고리가 있고, 범례가 "테두리는 고른 달입니다"라고 쓴다(PNG로 확인).
  const decoration = await cdp.call(node, `function(){return [this,...this.querySelectorAll('*')].some(e=>{
    const s=getComputedStyle(e);return (s.borderStyle!=='none'&&parseFloat(s.borderWidth)>0)||
      (s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0)||
      /(^|\\s)0px 0px 0px (?:[1-9][0-9]*(?:\\.[0-9]+)?|0\\.[0-9]*[1-9][0-9]*)px/.test(s.boxShadow);});}`);
  assert(decoration, '선택 기간의 별도 테두리 없음(구분 가능성은 PNG에서도 확인)');
}
async function screenLayout() {
  const dimensions = await cdp.eval('({w:innerWidth,s:document.documentElement.scrollWidth})');
  assert(dimensions.s <= dimensions.w + 1, '가로 넘침');
  for (const node of await matches(controlRoles, /^(일|월|년)$|이전|다음/)) {
    const box = await cdp.call(node, 'function(){const r=this.getBoundingClientRect();return {w:r.width,h:r.height};}');
    assert(box.w >= 44 && box.h >= 44, '전환/이동 조작 영역 44px 미만');
  }
}
async function motion(from, to, reduced) {
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  await unit(from);
  await cdp.eval(`window.__f12Motion=[];window.__f12MotionRAF=requestAnimationFrame(function sample(){
    window.__f12Motion.push(...document.getAnimations().filter(a=>a.playState==='running').map(a=>({
      duration:a.effect?.getTiming().duration, frames:a.effect?.getKeyframes().map(f=>({transform:f.transform,scale:f.scale,translate:f.translate,width:f.width,height:f.height,clipPath:f.clipPath}))})));
    window.__f12MotionRAF=requestAnimationFrame(sample);});`);
  try {
    await press(await find(controlRoles, new RegExp(`^${to}$`))); await pause(500); await settle();
    const animations = await cdp.eval('window.__f12Motion');
    const scaleSignature = (frame) => {
      const t = frame.transform || '';
      if (/scale/.test(t)) return t.match(/scale[XYZ3d]*\([^)]*\)/g)?.join(' ');
      const matrix = t.match(/^matrix\(([^)]+)\)$/)?.[1].split(',').map(Number);
      if (matrix) return [Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3])].join(',');
      const matrix3d = t.match(/^matrix3d\(([^)]+)\)$/)?.[1].split(',').map(Number);
      if (matrix3d) return [Math.hypot(...matrix3d.slice(0, 3)), Math.hypot(...matrix3d.slice(4, 7))].join(',');
      return t === 'none' ? '1,1' : undefined; // 평행 이동·회전만으로 확대/축소 판정하지 않는다.
    };
    const zoom = animations.some((a) => a.duration > 0 &&
      (['scale', 'width', 'height'].some((key) => new Set(a.frames?.map((f) => f[key]).filter(Boolean)).size > 1) ||
       new Set(a.frames?.map(scaleSignature).filter(Boolean)).size > 1));
    assert.equal(zoom, !reduced, reduced ? '모션 줄이기에서 확대/축소 실행' : '실제 크기 변화 모션 없음(페이드만으로 대체 불가)');
  } finally { await cdp.eval('cancelAnimationFrame(window.__f12MotionRAF);delete window.__f12Motion;delete window.__f12MotionRAF;'); }
}
try {
  edge = spawn(edgePath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let spawnError; edge.on('error', () => { spawnError = true; exited = true; }); edge.on('exit', () => { exited = true; });
  const port = await until(() => {
    assert(!spawnError, 'Edge 시작 실패'); const file = join(profile, 'DevToolsActivePort');
    return existsSync(file) && Number(readFileSync(file, 'utf8').split('\n')[0]);
  }, '자신의 Edge CDP 포트 조회 실패', 12000);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page'); assert(target, 'Edge 페이지 없음');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  cdp = new CDP(ws);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Accessibility.enable');
  await cdp.send('Network.enable'); await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: true });
  cdp.on('Page.javascriptDialogOpening', () => cdp.send('Page.handleJavaScriptDialog', { accept: false }));
  cdp.on('Runtime.exceptionThrown', () => report.errors.push('앱 JavaScript 예외 발생(본문 미기록)'));
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== BASE) { report.errors.push('시험 출처 외 요청 차단'); await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return; }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !(loginAllowed && request.method === 'POST' && url.pathname === '/api/auth/login')) {
      report.blocked_writes.push({ method: request.method, path: url.pathname });
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return;
    }
    if (fault && request.method === 'GET' && /^\/api\/(calendar(?:\/|$)|trades$)/.test(url.pathname)) {
      fault.hits++;
      if (fault.mode === 'hold') { held.add(requestId); return; }
      await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 500, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify({ detail: 'F12 합성 조회 오류입니다. 다시 시도해 주세요.' })).toString('base64') }); return;
    }
    await cdp.send('Fetch.continueRequest', { requestId });
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await until(() => cdp.eval('document.readyState==="complete"'), '로그인 페이지 준비 실패');
  loginAllowed = true;
  try {
    const status = await cdp.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(manifest.account)})}).then(r=>r.status)`);
    assert.equal(status, 200, '새 합성 시험 계정 로그인 실패');
  } finally { loginAllowed = false; }
  await reload(); await navigate();
  let baseline;
  await check('fixture/API 독립 기대값 선검사', async () => { baseline = await preflight(); });
  await check('일 보기 사진/거래 초록·빈 날짜 구분', async () => {
    await openMonth(2026, 5);
    for (const [date, expected] of [['2026-05-02', true], ['2026-05-29', true], ['2026-05-30', false]]) {
      const node = await periodDay(date);
      const green = await cdp.call(node, `function(){return [this,...this.querySelectorAll('*')].some(e=>{
        const c=getComputedStyle(e).backgroundColor.match(/[0-9.]+/g)?.map(Number);
        return c&&c[1]>c[0]+4&&c[1]>c[2]+4&&(c.length<4||c[3]>0);});}`);
      assert.equal(green, expected, '일 보기의 사진/거래 기준 초록 불일치');
    }
  });
  await check('월 12칸·선택월 요약·사진 distinct', async () => {
    await openMonth(2026, 5); await selectedDate('2026-05-29'); await unit('월');
    await grid(2026); await selection(2026, 5); await summary(2026, 5);
    await press(await find(['button'], /다음/)); await settle();
    await summary(2026, 5); // 표시 해 이동으로 선택월/요약을 바꾸지 않는다.
  });
  await check('년 10칸·빈 두칸·선택연도 item 요약', async () => {
    await openMonth(2026, 5); await unit('년'); await grid(2026, true); await selection(2026); await summary(2026);
    await press(await find(['button'], /다음/)); await settle(); await summary(2026);
  });
  await check('최신 기록일·직접거래·윤년·빈 달 기본일', async () => {
    for (const [month, expected] of Object.entries(spec.latest)) {
      const [year, number] = month.split('-').map(Number);
      const today = await cdp.eval('new Date().toLocaleDateString("sv-SE")');
      const hasRecord = spec.assets.some((a) => a.dates.some((d) => d.startsWith(month))) || spec.trades.some((t) => t.date.startsWith(month));
      await openMonth(year, number); await selectedDate(!hasRecord && today.startsWith(month) ? today : expected.record);
    }
    await openMonth(2026, 8); await unit('월'); await summary(2026, 8);
    const today = await cdp.eval('new Date().toLocaleDateString("sv-SE")');
    const currentMonth = today.slice(0, 7);
    if (!spec.assets.some((a) => a.dates.some((d) => d.startsWith(currentMonth))) && !spec.trades.some((t) => t.date.startsWith(currentMonth))) {
      const [year, number] = currentMonth.split('-').map(Number); await openMonth(year, number); await selectedDate(today);
    } else report.manual.push('실행일이 합성 기록 월과 겹침: 현재 빈 달의 오늘 기본값은 다른 빈 fixture로 확인 필요');
  });
  await check('월별 마지막 선택일·재로드 복원', async () => {
    await openMonth(2026, 5);
    await press(await periodDay('2026-05-04')); await selectedDate('2026-05-04');
    await openMonth(2026, 6); await openMonth(2026, 5); await selectedDate('2026-05-04');
    await reload(); await navigate(); await openMonth(2026, 5); await selectedDate('2026-05-04');
  });
  await check('조회 중/실패 구분·재시도', async () => {
    await openMonth(2026, 5); await unit('월');
    fault = { mode: 'hold', hits: 0 };
    try {
      await press(await period(2026, 10)); await settle();
      await until(() => fault.hits > 0, '준비 부족: 조회 지연 주입 경로 미도달');
      assert.match(await cdp.eval('document.body.innerText'), /불러오는 중|조회 중|확인 중/, '조회 중을 빈 상태로 표시');
      fault.mode = 'fail';
      for (const requestId of held) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
      held.clear();
      // 바인딩 정정(Claude 검증 2026-11-29): 달력 표시와 그 달 기록 확인이 따로 실패를 알리고 각자 "다시 시도"를 둔다(PNG 확인).
      // 재시도 버튼은 하나 이상이면 되고, 모두 눌러 오류가 모두 사라지는지 본다.
      await until(async () => (await matches(['button'], /다시 시도|재시도/)).length > 0, '오류 후 재시도 없음');
    } finally { fault = null; }
    for (let attempt = 0; attempt < 5; attempt++) {
      const retries = await matches(['button'], /다시 시도|재시도/);
      if (!retries.length) break;
      await press(retries[0]); await settle();
    }
    await until(async () => !(await matches(['button'], /다시 시도|재시도/)).length, '재시도 후 오류 미복구');
    await selectedDate('2026-10-01');
  });
  await check('실제 확대/축소·모션 줄이기', async () => {
    await openMonth(2026, 5);
    for (const reduced of [false, true]) for (const [from, to] of [['일', '월'], ['월', '년'], ['년', '월'], ['월', '일']]) await motion(from, to, reduced);
  });
  for (const width of [360, 390]) for (const theme of ['light', 'dark']) await check(`${width}px ${theme} 격자·넘침·PNG`, async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    await openMonth(2026, 5);
    for (const [label, isYear] of [['월', false], ['년', true]]) { await unit(label); await grid(2026, isYear); await screenLayout(); await screenshot(`f12-${width}-${theme}-${isYear ? 'year' : 'month'}`); }
  });
  await check('키보드 전환·연속 전환 마지막 상태', async () => {
    await openMonth(2026, 5); await press(await find(controlRoles, /^월$/), true); await settle(); await grid(2026);
    for (const value of ['년', '월', '일', '월', '년', '일']) await press(await find(controlRoles, new RegExp(`^${value}$`)));
    await settle(); await selectedDate('2026-05-04');
    await key('Tab', 'Tab', 9);
    assert(await cdp.eval('document.activeElement!==document.body&&!document.activeElement.closest("[inert],[aria-hidden=true]")'), '키보드 초점 유실');
  });
  await check('탐색 중 서버 무변경', async () => {
    assert.deepEqual(await readState(), baseline, 'UI 탐색이 서버 자료를 바꿨습니다.');
    assert.deepEqual(report.blocked_writes, [], 'UI 탐색에서 예기치 않은 쓰기 요청');
    assert.deepEqual(report.errors, [], '앱/네트워크 오류');
  });
  report.status = '자동 검사 통과·수동 항목 미확인';
} catch (error) { report.status = '실패 또는 준비 부족'; report.errors.push(error.message); process.exitCode = 1; }
finally {
  if (cdp) {
    for (const requestId of held) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
    await cdp.send('Browser.close').catch(() => {}); cdp.ws.close();
  }
  if (edge && !exited) { for (let i = 0; i < 20 && !exited; i++) await pause(100); if (!exited) edge.kill(); for (let i = 0; i < 20 && !exited; i++) await pause(100); }
  const within = relative(resolve(tmpdir()), resolve(work));
  assert(!isAbsolute(within) && !within.startsWith('..') && within.startsWith('moa-f12-edge-'), '임시 프로필 정리 범위 불일치');
  if (!edge || exited) {
    try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch { report.errors.push(`시작한 Edge 임시 프로필 정리 필요: ${profile}`); process.exitCode = 1; }
  } else { report.errors.push(`시작한 Edge 종료 미확인: ${profile}`); process.exitCode = 1; }
  if (report.errors.length) report.status = '실패 또는 준비 부족';
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, output, checks: report.checks, errors: report.errors }, null, 2));
}
async function periodDay(date) {
  const [year, month, day] = date.split('-').map(Number);
  return until(() => find(['button', 'gridcell'], new RegExp(`${year}년\\s*${month}월\\s*${day}일|${escape(date)}`), false), '날짜 칸 접근성 이름 없음');
}
