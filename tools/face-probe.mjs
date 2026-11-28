// Probe the avatar's face: which expression weights change it, and does the SDK blink on its own.
// Usage (Windows node): APP_URL, CDP_PORT, OUT_DIR, MODE=probe|idle|<custom js file>
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = Number(process.env.CDP_PORT || 9625), out = process.env.OUT_DIR || '.';
mkdirSync(out, { recursive: true });
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', `--remote-debugging-port=${port}`, '--mute-audio',
  '--user-data-dir=C:\\Users\\user\\AppData\\Local\\Temp\\mio-face-' + Date.now(), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--window-size=1100,900', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const logs = [];
ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? m.error); pending.delete(m.id); }
  if (m.method === 'Runtime.consoleAPICalled' && ['warning','error'].includes(m.params.type)) logs.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200)); });
const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, userGesture: true }); return r?.result?.value ?? r?.exceptionDetails?.exception?.description ?? r; };
const clip = { x: Number(process.env.CX || 380), y: Number(process.env.CY || 70), width: Number(process.env.CW || 340), height: Number(process.env.CH || 260), scale: 1 };
const shot = async (name, full) => { const r = await send('Page.captureScreenshot', { format: 'png', ...(full ? {} : { clip }) }); writeFileSync(`${out}\\${name}.png`, Buffer.from(r.data, 'base64')); };
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
if (process.env.REDUCED) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await send('Page.navigate', { url: (process.env.APP_URL || 'http://127.0.0.1:4425/') + '?code=test-code' });
await sleep(6000);
await js(`document.getElementById('wake').click()`);
await sleep(5000);
for (let i = 0; i < 160 && !(await js(`document.getElementById('stage').dataset.booting === 'false' && !!document.getElementById('presenter').getBoneTransform?.('head')`)); i++) { await shot('wait', true); await sleep(500); }
console.log('booted');
await sleep(2000);
const mode = process.env.MODE || 'probe';
const P = `document.getElementById('presenter')`;
if (mode === 'full') { await shot('full', true); }
if (mode === 'probe') {
  await shot('p-base');
  const names = ['happy','angry','sad','relaxed','surprised','aa','ih','ou','ee','oh','blink','blinkLeft','blinkRight','lookUp','lookDown','lookLeft','lookRight','neutral','attentionLeft','attentionRight','attentionUp','attentionDown'];
  for (const n of names) { await js(`${P}.setExpressionWeight('${n}', 1)`); await sleep(350); await shot('p-' + n); await js(`${P}.setExpressionWeight('${n}', 0)`); await sleep(150); }
}
if (mode === 'idle') {
  for (let i = 0; i < 40; i++) { await shot('i-' + String(i).padStart(2, '0')); await sleep(250); }
}
if (mode === 'cast' && process.env.CHAT) {
  await js(`window.__st=[]; new MutationObserver(()=>window.__st.push([Math.round(performance.now()), document.getElementById('stage').dataset.state])).observe(document.getElementById('stage'),{attributes:true,attributeFilter:['data-state']}); window.__t0=Math.round(performance.now()); const i=document.querySelector('input[type=text], #text, input:not([type])'); 0`);
}
if (mode === 'cast') {
  const frames = [];
  ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.method === 'Page.screencastFrame') { frames.push([Date.now(), m.params.data]); send('Page.screencastFrameAck', { sessionId: m.params.sessionId }); } });
  await send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1100, maxHeight: 900, everyNthFrame: 1 });
  if (process.env.CHAT) { await js(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>x.placeholder&&x.placeholder.startsWith('Or type'));i.value=${JSON.stringify(process.env.CHAT)};i.dispatchEvent(new Event('input',{bubbles:true}));i.form?i.form.requestSubmit():document.querySelector('#send, button[type=submit]').click();})()`); }
  await sleep(Number(process.env.CAST_MS || 12000));
  if (process.env.CHAT) console.log('states (ms since cast start approx):', JSON.stringify(await js('window.__st.map(([t,s])=>[t-window.__t0,s])')));
  await send('Page.stopScreencast');
  console.log('frames', frames.length);
  const t0 = frames[0]?.[0] || 0;
  frames.forEach(([t, d], i) => writeFileSync(`${out}\\c-${String(i).padStart(3, '0')}-${t - t0}.jpg`, Buffer.from(d, 'base64')));
}
if (mode === 'eval') { console.log(JSON.stringify(await js(process.env.EVAL))); }
console.log(logs.join('\n'));
await send('Browser.close'); await sleep(300); edge.kill(); process.exit(0);
