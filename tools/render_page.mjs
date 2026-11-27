// Render a local HTML or SVG file to a PNG with headless Edge (CDP).
// Usage: node tools/render_page.mjs <input.html|svg> <output.png> <width> <height> [transparent]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [input, output, w = '512', h = '512', transparent] = process.argv.slice(2);
if (!input || !output) { console.error('usage: render_page.mjs <input> <output.png> <width> <height> [transparent]'); process.exit(2); }
const PORT = 9338;
const profile = mkdtempSync(join(tmpdir(), 'moa-render-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });
let target;
for (let i = 0; i < 40 && !target; i++) {
  await sleep(250);
  try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ }
}
if (!target) { edge.kill(); throw new Error('browser did not start'); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: Number(w), height: Number(h), deviceScaleFactor: 1, mobile: false });
if (transparent) await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
await send('Page.navigate', { url: pathToFileURL(resolve(input)).href });
await sleep(900);
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(resolve(output), Buffer.from(shot.result.data, 'base64'));
ws.close();
edge.kill();
await sleep(300);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* still locked; the OS temp cleaner takes it */ }
console.log('wrote', resolve(output));
process.exit(0);
