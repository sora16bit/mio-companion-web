import { spawn } from 'node:child_process';
// Browser scenarios for the check-in (care), welcome back (memory/greet) and the user's name, in headless Edge.
// Uses a still canvas as the shared screen and skews Date.now() in the page to skip the 40 s / 150 s waits.
// Env: APP_URL, CDP_PORT, PASSCODE. Costs a handful of API calls.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = Number(process.env.CDP_PORT || 9621);
const APP = process.env.APP_URL || 'http://127.0.0.1:4421/';
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', `--remote-debugging-port=${port}`, '--mute-audio',
  '--user-data-dir=C:\\Users\\user\\AppData\\Local\\Temp\\mio-care-' + Date.now(), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--window-size=1100,900', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200)); });
const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, userGesture: true }); return r?.result?.value ?? r?.exceptionDetails?.exception?.description ?? r; };
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
// in every new document: a skewable clock, a fetch spy for /api/turn, optional slow greet
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const real = Date.now.bind(Date); window.__skew = 0; Date.now = () => real() + window.__skew;
  window.__turns = []; const f = window.fetch.bind(window); const t0 = real();
  window.fetch = async (url, opts) => {
    if (String(url).includes('/api/turn')) {
      const b = JSON.parse(opts.body); const e = { at: ((real() - t0) / 1000).toFixed(1), kind: b.kind, user: b.user, image: !!b.image, memory: b.memory || '' };
      window.__turns.push(e);
      if (b.kind === 'greet' && localStorage.getItem('x-slow-greet')) await new Promise((r) => setTimeout(r, 7000));
      const res = await f(url, opts); res.clone().json().then((j) => { e.text = j.text; e.decision = j.decision; }).catch(() => {}); return res;
    }
    return f(url, opts);
  };
})()` });
const say = (s) => console.log(s);
const lines = async () => (await js(`[...document.querySelectorAll('#log li.mio')].map(l => l.textContent)`)) || [];
const turns = async () => await js(`JSON.stringify(window.__turns)`).then(JSON.parse);
const count = async (kind) => (await turns()).filter((t) => t.kind === kind).length;
async function load(label) {
  await send('Page.navigate', { url: APP + '?code=' + (process.env.PASSCODE || 'test-code') });
  await sleep(5000);
  const t = Date.now();
  await js(`document.getElementById('wake').click()`);
  for (let i = 0; i < 40; i++) { await sleep(500); if ((await lines()).length) break; }
  say(`[${label}] greeting after ${((Date.now() - t) / 1000).toFixed(1)}s: ${JSON.stringify(await lines())}`);
  say(`[${label}] greet calls: ${JSON.stringify((await turns()).filter((x) => x.kind === 'greet'))}`);
}
const setSettings = async (obj) => { await js(`(() => { document.getElementById('settings-button').click(); const f = document.querySelector('#settings form'); for (const [k, v] of Object.entries(${JSON.stringify(obj)})) f.elements[k].value = v; document.getElementById('settings').close('save'); })()`); await sleep(300); };
const skew = (ms) => js(`window.__skew += ${ms}`);
const shareStill = async () => {
  await js(`(() => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); let n = 0;
    const draw = () => { g.fillStyle = '#1e3a8a'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.font = 'bold 54px sans-serif'; g.fillText('Quarterly report draft', 60, 360); g.fillRect(1200, 20 + (n++ % 2), 4, 4); };
    draw(); setInterval(draw, 200); navigator.mediaDevices.getDisplayMedia = async () => c.captureStream(5); })()`);
  await js(`document.getElementById('share').click()`);
};
const careWindow = async (label, ms) => { const before = await count('care'); const seen = new Set(await lines()); await sleep(ms); const now = await lines(); say(`[${label}] care calls in ${ms / 1000}s: ${(await count('care')) - before}; new lines: ${JSON.stringify(now.filter((l) => !seen.has(l)))}`); };

// ---- visit 1: no memory, user name Sam
await send('Page.navigate', { url: APP }); await sleep(1000);
await js(`localStorage.setItem('mio-settings', JSON.stringify({ name: 'Mio', tone: 'cheerful', language: 'en', talk: 'often', user: 'Sam' })); localStorage.removeItem('mio-memory'); localStorage.removeItem('x-slow-greet')`);
await load('visit1');
await shareStill();
for (let i = 0; i < 40; i++) { await sleep(500); if ((await turns()).some((x) => x.kind === 'observe' && x.text)) break; }
await sleep(9000);
say('lines after share: ' + JSON.stringify(await lines()));
say('observe calls: ' + JSON.stringify((await turns()).filter((x) => x.kind === 'observe')));
// quiet mode: gap elapsed but she must stay silent
await js(`document.getElementById('share-pause').click()`); await skew(60000);
await careWindow('quiet-mode', 6000);
await js(`document.getElementById('share-pause').click()`);
await careWindow('quiet-off (expect 1, once)', 12000);
await skew(20000); await careWindow('20s later (expect 0: check-in counts as activity)', 6000);
await skew(60000); await careWindow('60s later (expect 1)', 12000);
say('care calls: ' + JSON.stringify((await turns()).filter((x) => x.kind === 'care')));
// frequency settings
await setSettings({ talk: 'sometimes' });
await skew(100000); await careWindow('sometimes +100s (expect 0)', 5000);
await skew(60000); await careWindow('sometimes +160s (expect 1)', 12000);
await setSettings({ talk: 'asked' }); await skew(600000); await careWindow('only when asked (expect 0)', 6000);
await setSettings({ talk: 'often' });
// stop sharing: farewell, memory saved
await js(`document.getElementById('share-stop').click()`); await sleep(6000);
say('after stop: ' + JSON.stringify(await lines()) + ' status=' + (await js(`document.getElementById('status').textContent`)));
say('stored memory: ' + (await js(`localStorage.getItem('mio-memory')`)));
// ---- visit 2: welcome back
await load('visit2 (memory)');
say('stored memory unchanged by a visit without notes: ' + (await js(`localStorage.getItem('mio-memory')`)));
// ---- visit 3: slow API
await js(`localStorage.setItem('x-slow-greet', '1')`);
await load('visit3 (slow greet)');
await js(`localStorage.removeItem('x-slow-greet')`);
// ---- forget, then plain greeting and an empty name
await js(`document.getElementById('settings-button').click(); document.getElementById('forget').click()`); await sleep(300);
say('after Forget me, stored: ' + (await js(`localStorage.getItem('mio-memory')`)));
await js(`document.getElementById('settings').close()`);
await setSettings({ user: '' });
await load('visit4 (forgotten, no name)');
await shareStill(); await sleep(14000); await skew(60000); await careWindow('no-name care', 12000);
say('turns with user field: ' + JSON.stringify((await turns()).map((x) => [x.kind, x.user])));
say('lines: ' + JSON.stringify(await lines()));
say(errors.length ? errors.join('\n') : 'no uncaught exceptions');
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
