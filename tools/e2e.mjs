import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// End-to-end check in headless Edge (run with Windows node): passcode, avatar, unprompted remarks on a fake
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
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: Number(process.env.DSF || 1), mobile: false });
await send('Page.navigate', { url: APP_URL });
await sleep(3000);
console.log('gate open:', await js(`document.getElementById('gate').open`));
await js(`(() => { const f = document.getElementById('gate-form'); f.elements.passcode.value = '${process.env.PASSCODE || 'test-code'}'; f.requestSubmit(); })()`);
for (let i = 0; i < 40; i++) { await sleep(500); if (await js(`document.getElementById('stage').dataset.booting`) === 'false') { console.log('avatar ready at', (i + 1) * 0.5, 's after passcode'); break; } }
await sleep(4000);
// fake shared screen: a canvas whose content changes every 10 s
await js(`(() => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d');
  const slides = [['#c2410c', 'SUMMER MARKET poster: warm orange or cool blue?'], ['#1e3a8a', 'Boss fight! HP 12/100 and the dragon is charging'], ['#166534', 'Recipe: miso ramen with charred garlic oil']];
  let i = 0; const draw = () => { const [bg, text] = slides[i % slides.length]; g.fillStyle = bg; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.font = 'bold 54px sans-serif'; g.fillText(text, 60, 360); i++; };
  draw(); setInterval(draw, 10000);
  navigator.mediaDevices.getDisplayMedia = async () => c.captureStream(5);
  return 'ok';
})()`);
console.log('avatar canvas:', await js(`(() => { const f = (r) => { for (const e of r.querySelectorAll('*')) { if (e.tagName === 'CANVAS') return e; const i = e.shadowRoot && f(e.shadowRoot); if (i) return i; } return null; }; const c = f(document.getElementById('presenter')); return c ? c.width + 'x' + c.height + ' css ' + c.clientWidth + 'x' + c.clientHeight + ' dpr ' + window.devicePixelRatio : 'none'; })()`));
writeFileSync(OUT + 'main-cold.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await js(`document.getElementById('share').click()`);
const t0 = Date.now(); const seen = new Set();
for (let k = 0; k < 64; k++) {
  await sleep(500);
  const lines = await js(`[...document.querySelectorAll('#log li.mio')].map(l => l.textContent)`);
  for (const l of lines || []) if (!seen.has(l)) { seen.add(l); console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', l); }
}
writeFileSync(OUT + 'main-sharing.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
console.log('open mini:', await js(`document.getElementById('mini-button').click(), new Promise(r => setTimeout(() => r(!!window.__miniWindow && !window.__miniWindow.closed), 2500))`));
console.log('mini log items:', await js(`window.__miniWindow.document.querySelectorAll('.log li').length`));
await js(`(() => { const d = window.__miniWindow.document; d.querySelector('.mini-chat-toggle').click(); d.querySelector('.chat input').value = 'Which slide did you like best?'; d.querySelector('.chat').requestSubmit(); })()`);
await sleep(9000);
console.log('after mini chat:', await js(`[...window.__miniWindow.document.querySelectorAll('.log li')].slice(0, 2).map(l => l.textContent).join(' || ')`));
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const pip = targets.find((t) => t.url === 'about:blank' && t.type === 'page' && t.id !== target.id) || targets.find((t) => /pip|picture/i.test(t.type + t.title));
console.log('targets:', targets.map((t) => t.type + ':' + t.title.slice(0, 20) + ':' + t.url.slice(0, 30)).join(' | '));
if (pip?.webSocketDebuggerUrl) {
  const w2 = new WebSocket(pip.webSocketDebuggerUrl); await new Promise((r) => w2.addEventListener('open', r));
  const shot = (name) => new Promise((res) => { const h = ({ data }) => { const m = JSON.parse(data); if (m.id === 1) { w2.removeEventListener('message', h); writeFileSync(name, Buffer.from(m.result.data, 'base64')); res(); } }; w2.addEventListener('message', h); w2.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } })); });
  await shot(OUT + 'mini-chat.png');
  await js(`window.__miniWindow.document.querySelector('.mini-chat-toggle').click()`); await sleep(600);
  await shot(OUT + 'mini-big.png');
  console.log('resize:', await js(`(() => { try { window.__miniWindow.resizeTo(240, 230); return 'ok'; } catch (e) { return String(e); } })()`)); await sleep(1200);
  await shot(OUT + 'mini-small.png');
}
console.log(logs.filter((l) => !/deprecated/i.test(l)).slice(-12).join('\n'));
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
