// Lead UI check: drive headless Edge over CDP at phone width against a temp-data server.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.argv[2] || 'http://127.0.0.1:8775';
const shots = join(here, 'shots');
const profile = join(here, 'edge-profile');
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });

let target;
for (let i = 0; i < 40 && !target; i++) {
  await sleep(250);
  try {
    const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
    target = list.find((t) => t.type === 'page');
  } catch { /* not up yet */ }
}
if (!target) { edge.kill(); throw new Error('browser did not start'); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
};
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text };
  return r.result?.result?.value;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, name + '.png'), Buffer.from(r.result.data, 'base64'));
};
const metrics = () => evaluate(`(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < innerHeight * 6; };
  const label = (e) => (e.getAttribute('aria-label') || e.textContent || e.value || e.placeholder || '').trim().replace(/\\s+/g, ' ').slice(0, 16);
  const els = [...document.querySelectorAll('a, button, input:not([type=hidden]), select, textarea, summary, [role=button]')].filter(vis);
  const small = els.map((e) => { const r = e.getBoundingClientRect(); return { tag: e.tagName.toLowerCase(), cls: (e.className || '').toString().slice(0, 30), label: label(e), w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter((o) => o.h < 44 || o.w < 44);
  const smallFont = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea')].filter(vis)
    .map((e) => ({ id: e.id || e.name || e.className, px: parseFloat(getComputedStyle(e).fontSize) })).filter((o) => o.px < 16);
  const wide = [...document.querySelectorAll('body *')].filter(vis).filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
    .slice(0, 5).map((e) => e.tagName.toLowerCase() + '.' + (e.className || '').toString().slice(0, 30));
  return { hash: location.hash, innerWidth, scrollWidth: document.documentElement.scrollWidth, overflowX: document.documentElement.scrollWidth > innerWidth, wide, small, smallFont };
})()`);

const report = { base: BASE, views: {}, notes: [] };
const visit = async (name, hash, wait = 1200) => {
  if (hash !== null) await evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await sleep(wait);
  await shot(name);
  report.views[name] = await metrics();
};

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true });
await send('Page.navigate', { url: BASE + '/' });
await sleep(2000);
await shot('01-setup');
report.views['01-setup'] = await metrics();

// create the owner account through the real form
report.notes.push({ setupForm: await evaluate(`(() => {
  const set = (id, v) => { const e = document.getElementById(id); if (!e) return false; e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; };
  const ok = [set('setup-username', 'tester'), set('setup-password', 'verify-pass-123'), set('setup-password2', 'verify-pass-123')];
  const form = document.getElementById('setup-form');
  const visible = form && !form.hidden;
  form?.querySelector('button[type=submit]')?.click();
  return { ok, visible };
})()`) });
await sleep(2000);
await shot('02-first-run');
report.views['02-first-run'] = await metrics();
report.notes.push({ status: await evaluate(`fetch('/api/auth/status').then((r) => r.json())`) });

// seed neutral images (no financial numbers) and metadata through the API from the page context
report.notes.push({ seed: await evaluate(`(async () => {
  const make = (w, h, color, text) => new Promise((res) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
    x.fillStyle = color; x.fillRect(0, 0, w, h); x.fillStyle = '#fff'; x.font = 'bold 64px sans-serif'; x.fillText(text, 60, 200);
    for (let i = 0; i < 14; i++) { x.fillStyle = 'rgba(255,255,255,' + (0.15 + (i % 3) * 0.1) + ')'; x.fillRect(60, 320 + i * 130, w - 120, 80); }
    c.toBlob(res, 'image/jpeg', 0.85);
  });
  const up = async (blob, name) => { const f = new FormData(); f.append('files', blob, name); const r = await fetch('/api/assets', { method: 'POST', body: f }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j.items[0]; };
  const patch = async (id, body) => { const r = await fetch('/api/assets/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
  const a = await up(await make(1080, 2340, '#2b5fd9', '검증용 이미지 A'), 'KakaoTalk_20261118_101010.jpg');
  const b = await up(await make(1080, 2340, '#c0392b', '검증용 이미지 B'), 'Screenshot_20261118_long_file_name_for_wrapping_check.jpg');
  const c = await up(await make(1080, 1600, '#27ae60', '검증용 이미지 C'), 'capture-c.jpg');
  const d = await up(await make(1080, 2340, '#8e44ad', '검증용 이미지 D'), 'capture-d.jpg');
  await patch(a.id, { title: '삼성전자 매수 기록', dates: ['2026-11-17', '2026-11-18'], instruments: ['삼성전자'], tags: ['분할매수'], kind: 'trade', side: 'buy', note: '화면 확인용 메모입니다.' });
  await patch(b.id, { title: '기아 매도 기록', dates: ['2026-11-18'], instruments: ['기아', 'KODEX 미국나스닥100레버리지(합성 H) 긴 종목명 확인'], tags: ['익절', '긴태그이름확인용태그'], kind: 'trade', side: 'sell' });
  await patch(d.id, { title: 'NAVER 보유 현황', dates: ['2026-11-10'], instruments: ['NAVER'], kind: 'holdings', status: 'confirmed' });
  return { uploaded: 4, undated: c.id };
})()`) });

await send('Page.reload');
await sleep(2200);
await visit('03-dates', null, 300);
await visit('04-instruments', '#/instruments');
await visit('05-search', '#/search');
await visit('06-inbox', '#/inbox');
await visit('07-upload', '#/upload');
await evaluate(`location.hash = '#/dates'`);
await sleep(1200);
report.notes.push({ openDetail: await evaluate(`(() => { const img = document.querySelector('#view img'); const t = img && (img.closest('a,button,[role=button]') || img); if (!t) return 'no thumbnail found'; t.click(); return 'clicked ' + t.tagName; })()`) });
await sleep(1800);
await shot('08-detail');
report.views['08-detail'] = await metrics();
await evaluate(`window.scrollTo(0, 700); const d = document.getElementById('detail'); if (d) d.scrollTop = 700;`);
await sleep(500);
await shot('09-detail-form');

await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await evaluate(`location.hash = '#/dates'`);
await send('Page.reload');
await sleep(2200);
await shot('10-desktop-dates');
report.views['10-desktop-dates'] = await metrics();

report.errors = [...new Set(errors)];
writeFileSync(join(shots, 'report.json'), JSON.stringify(report, null, 2));
for (const [name, v] of Object.entries(report.views)) {
  console.log(`${name}  overflowX=${v?.overflowX} (${v?.scrollWidth}/${v?.innerWidth})  small=${v?.small?.length}  smallFont=${v?.smallFont?.length}  wide=${JSON.stringify(v?.wide)}`);
}
console.log('notes', JSON.stringify(report.notes));
console.log('errors', JSON.stringify(report.errors));
ws.close();
edge.kill();
await sleep(300);
process.exit(0);
