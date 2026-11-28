import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Talk-path timing: fake mic playing a TTS clip, hold/release #talk, time release -> user text -> reply -> first audio. Env as e2e.mjs, plus SHARE=1, RUNS.
// (derived from e2e.mjs) End-to-end check in headless Edge (run with Windows node): passcode, avatar, unprompted remarks on a fake
// changing screen, mini window, mini chat. Env: APP_URL, CDP_PORT, EDGE_PROFILE, PASSCODE, OUT_DIR.
const port = Number(process.env.CDP_PORT || 9555);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4400/';
const OUT = (process.env.OUT_DIR || '.') + '/';
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', `--remote-debugging-port=${port}`,
  '--user-data-dir=' + (process.env.EDGE_PROFILE || 'C:\\Users\\user\\AppData\\Local\\Temp\\mio-web-edge-' + port), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--mute-audio',
  '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--window-size=1100,900', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const logs = [];
ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); }
  if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 160));
  if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200)); });
const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, userGesture: true }); return r?.result?.value ?? r?.exceptionDetails?.exception?.description ?? r; };
await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: APP_URL });
await sleep(3000);
console.log('gate open:', await js(`document.getElementById('gate').open`));
await js(`(() => { const f = document.getElementById('gate-form'); f.elements.passcode.value = '${process.env.PASSCODE || 'test-code'}'; f.requestSubmit(); })()`);
for (let i = 0; i < 40; i++) { await sleep(500); if (await js(`document.getElementById('stage').dataset.booting`) === 'false') { console.log('avatar ready at', (i + 1) * 0.5, 's after passcode'); break; } }
await sleep(4000);

const RUNS = Number(process.env.RUNS || 3);
await js(`(async () => {
  window.__ev = [];
  const T = () => Math.round(performance.now());
  const p = document.getElementById('presenter');
  const orig = p.presentDirect.bind(p);
  p.presentDirect = (o) => { window.__ev.push(['speak:' + o.displayText.slice(0, 20), T()]); return orig(o); };
  const of = window.fetch; window.fetch = (...a) => { const u = String(a[0]); const t0 = T(); return of(...a).then((r) => { window.__ev.push(['fetch ' + u + ' headers', T(), t0]); return r; }); };
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) window.__ev.push([n.className + ': ' + n.textContent.slice(0, 60), T()]); }).observe(document.getElementById('log'), { childList: true });
  const ctx = new AudioContext(); const dest = ctx.createMediaStreamDestination();
  const res = await of('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json', 'x-demo-passcode': '${process.env.PASSCODE || 'test-code'}' }, body: JSON.stringify({ text: 'Hey Mio, what do you think of this poster?' }) });
  window.__clip = await ctx.decodeAudioData(await res.arrayBuffer());
  window.__play = () => { const s = ctx.createBufferSource(); s.buffer = window.__clip; s.connect(dest); s.start(); };
  navigator.mediaDevices.getUserMedia = async () => dest.stream;
  if (${process.env.SHARE ? 'true' : 'false'}) {
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d');
    g.fillStyle = '#c2410c'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.font = 'bold 54px sans-serif'; g.fillText('SUMMER MARKET poster: warm orange or cool blue?', 60, 360);
    setInterval(() => g.fillRect(0, 0, 1, 1), 100);
    navigator.mediaDevices.getDisplayMedia = async () => c.captureStream(5);
    document.getElementById('share').click();
  }
  return 'ok';
})()`);
if (process.env.SHARE) await sleep(3000);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const res = [];
for (let r = 0; r < RUNS; r++) {
  await js(`window.__ev = []`);
  await js(`document.getElementById('talk').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true }))`);
  await sleep(500); await js(`window.__play()`); await sleep(3300);
  const rel = await js(`(() => { const t = Math.round(performance.now()); document.getElementById('talk').dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true })); return t; })()`);
  await sleep(9000);
  const ev = await js(`window.__ev`);
  const at = (f) => { const e = ev.find(f); return e ? e[1] - rel : null; };
  const row = { user: at((e) => /^user:/.test(e[0])), mioLog: at((e) => /^mio:/.test(e[0])), firstSpeech: at((e) => e[0].startsWith('speak:') && !/^speak:(Hmm|Okay)/.test(e[0])), filler: at((e) => /^speak:(Hmm|Okay)/.test(e[0])) };
  res.push(row);
  console.log('run', r, JSON.stringify(row), ev.filter((e) => e[0].startsWith('user:') || e[0].startsWith('mio:')).map((e) => e[0]).join(' || '));
  await sleep(500);
}
for (const k of ['user', 'mioLog', 'firstSpeech']) console.log('median release->' + k + ':', med(res.map((x) => x[k]).filter((x) => x != null)), 'ms');
console.log(logs.filter((l) => !/deprecated|setEmotion/i.test(l)).slice(-8).join('\n'));
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
