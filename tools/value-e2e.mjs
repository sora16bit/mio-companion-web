import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = Number(process.env.CDP_PORT||9623); const FOCUS = process.env.FOCUS||''; const TAG = process.env.TAG||'v'; const SECS = Number(process.env.SECS||50);
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', `--remote-debugging-port=${port}`, '--mute-audio',
  '--user-data-dir=C:\\Users\\user\\AppData\\Local\\Temp\\mio-sample-' + Date.now(), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--window-size=1100,900', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const logs = [];
ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200)); });
const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, userGesture: true }); return r?.result?.value ?? r?.exceptionDetails?.exception?.description ?? r; };
await send('Runtime.enable'); await send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('mio-settings', JSON.stringify({focus:${JSON.stringify(FOCUS)}}))`}); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: (process.env.APP_URL || 'http://127.0.0.1:4400/') + '?code=' + (process.env.PASSCODE || 'test-code') });
await sleep(6000);
console.log('gate open:', await js(`document.getElementById('gate').open`), '| wake visible:', await js(`!document.getElementById('wake').hidden`), '| url:', await js('location.href'));
writeFileSync('sample-0.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await js(`document.getElementById('wake').click()`);
await sleep(5000);
await js(`document.getElementById('sample').click()`);
const t0 = Date.now(); const seen = new Set();
for (let k = 0; k < SECS*2; k++) {
  await sleep(500);
  const lines = await js(`[...document.querySelectorAll('#log li.mio')].map(l => l.textContent)`);
  for (const l of lines || []) if (!seen.has(l)) { seen.add(l); console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', l); }
}
await js(`document.getElementById('share-focus').textContent`).then(v=>console.log('focus line:',v));
writeFileSync(`${process.env.OUT_DIR}\\${TAG}-sharing.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await js(`document.getElementById('share-stop').click()`); await sleep(1500);
console.log('recap:', await js(`document.getElementById('recap').hidden ? 'HIDDEN' : document.getElementById('recap').innerText`));
for (const w of [1100, 700]) { await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(600);
  writeFileSync(`${process.env.OUT_DIR}\\${TAG}-recap-${w}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); }
console.log(logs.join('\n'));
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
