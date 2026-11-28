import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Backdrop preview: for each hour in HOURS, load the page, enter the passcode, wait for the avatar, put a caption up and save PNGs.
// Env: APP_URL, CDP_PORT, OUT_DIR, HOURS (comma list), MINI=1 also opens the mini window and saves it.
const port = Number(process.env.CDP_PORT || 9626); const OUT = (process.env.OUT_DIR || '.') + '/';
const hours = (process.env.HOURS || '23,7,13,18').split(',');
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', `--remote-debugging-port=${port}`,
  '--user-data-dir=C:\\Users\\user\\AppData\\Local\\Temp\\mio-scene-edge-' + port + '-' + Date.now(), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio', '--window-size=1100,900', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'log') console.log('console.' + m.params.type, m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200)); if (m.method === 'Network.loadingFailed') console.log('netfail', m.params.errorText, m.params.requestId); if (m.method === 'Network.requestWillBeSent' && !/127.0.0.1/.test(m.params.request.url)) console.log('req', m.params.request.url.slice(0,120)); if (m.method === 'Runtime.exceptionThrown') console.log('exception', (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300)); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, userGesture: true }); return r?.result?.value ?? r?.exceptionDetails?.exception?.description ?? r; };
const save = async (name) => writeFileSync(OUT + name, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await send('Network.enable'); await send('Page.addScriptToEvaluateOnNewDocument', { source: `const f = window.fetch; window.fetch = (...a) => f(...a).catch((e) => { console.warn('FETCHFAIL ' + String(a[0]?.url || a[0]).slice(0, 80)); throw e; });` }); await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
for (const hr of hours) {
  await send('Page.navigate', { url: process.env.APP_URL + '?hour=' + hr });
  await sleep(2500);
  await js(`(() => { const f = document.getElementById('gate-form'); if (f && document.getElementById('gate').open) { f.elements.passcode.value = 'test-code'; f.requestSubmit(); } })()`);
  if (process.env.SKIP_WAIT !== '1') for (let i = 0; i < 60; i++) { await sleep(500); if (await js(`document.getElementById('stage').dataset.booting`) === 'false') { console.log(hr, 'ready', i / 2); break; } }
  await sleep(1500);
  if (process.env.PROBE) console.log('probe', await js(`Promise.all(['/mio.vrm','/motions/idle.vrma','/motions/talking.vrma','/motions/talking_both.vrma','/motions/listening.vrma','/motions/idle_look.vrma','/motions/idle_sway.vrma'].map(u => fetch(u).then(r => u+' '+r.status).catch(e => u+' ERR '+e)))`));
  await save(`h${hr.replace(/[^0-9a-z]/g, '_')}-clean.png`);
  await js(`(() => { const c = document.getElementById('caption'); c.textContent = 'Mm, that ramen looks good. Want to take a short break with me?'; c.classList.add('on'); })()`);
  await sleep(500); await save(`h${hr.replace(/[^0-9a-z]/g, '_')}-caption.png`);
  if (process.env.MINI === '1') {
    await js(`document.getElementById('mini-button').click()`); await sleep(2500);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const pip = targets.find((t) => t.url === 'about:blank' && t.type === 'page' && t.id !== target.id);
    if (pip) { const w2 = new WebSocket(pip.webSocketDebuggerUrl); await new Promise((r) => w2.addEventListener('open', r));
      const shot = (name) => new Promise((res) => { const h = ({ data }) => { const m = JSON.parse(data); if (m.id === 1) { w2.removeEventListener('message', h); writeFileSync(name, Buffer.from(m.result.data, 'base64')); res(); } }; w2.addEventListener('message', h); w2.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } })); });
      await shot(OUT + `h${hr.replace(/[^0-9a-z]/g, '_')}-mini-big.png`);
      await js(`window.__miniWindow.resizeTo(250, 200)`); await sleep(1200); await shot(OUT + `h${hr.replace(/[^0-9a-z]/g, '_')}-mini-small.png`);
      await js(`window.__miniWindow.close()`); }
  }
}
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
