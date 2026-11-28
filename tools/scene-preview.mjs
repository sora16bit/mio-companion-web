import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// No-SDK preview of backdrop(): paints it for each hour and writes the full 1280x720 PNG plus the middle crop the stage shows (stretched 944x575). Env: APP_URL, CDP_PORT, OUT_DIR, HOURS.
const port = Number(process.env.CDP_PORT || 9626); const OUT = (process.env.OUT_DIR || '.') + '/';
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', `--remote-debugging-port=${port}`, '--user-data-dir=C:\\Users\\user\\AppData\\Local\\Temp\\mio-scene-pv-' + Date.now(), 'about:blank'], { stdio: 'ignore' });
let target; for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.value;
for (const hr of (process.env.HOURS || '23,7,13,18').split(',')) {
  await send('Page.navigate', { url: process.env.APP_URL + '?hour=' + hr }); await sleep(1500);
  const [full, crop] = await js(`(async () => { const src = await (await fetch('/app.js')).text(); const fn = src.slice(src.indexOf('async function backdrop()'), src.indexOf('// Expression and gaze')); const backdrop = new Function(fn + '; return backdrop;')(); const b = await backdrop(); const bm = await createImageBitmap(b); const c = document.createElement('canvas'); c.width = 944; c.height = 575; c.getContext('2d').drawImage(bm, 400, 195, 480, 170, 0, 0, 944, 575);
    const rd = (blob) => new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); }); return [await rd(b), c.toDataURL('image/png')]; })()`);
  writeFileSync(OUT + `pv${hr}-full.png`, Buffer.from(full.split(',')[1], 'base64')); writeFileSync(OUT + `pv${hr}-crop.png`, Buffer.from(crop.split(',')[1], 'base64'));
}
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
