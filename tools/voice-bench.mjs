// Times the voice stages against a running dev server (Windows node). Env: BASE, PASSCODE, N.
const BASE = process.env.BASE || 'http://127.0.0.1:4411';
const N = Number(process.env.N || 4);
const H = { 'content-type': 'application/json', 'x-demo-passcode': process.env.PASSCODE || 'test-code' };
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: H, body: JSON.stringify(b) });
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const speech = Buffer.from(await (await post('/api/tts', { text: 'Hey Mio, what do you think of this poster?' })).arrayBuffer());
const audio = speech.toString('base64');
const first = (t) => (t.match(/[^.!?]+[.!?]*/) || [t])[0].trim();
const sep = { stt: [], turn: [], tts: [], total: [] }, one = { user: [], turn: [], audio: [], total: [] };
for (let i = 0; i < N; i++) {
  let t = performance.now(); const t0 = t;
  const { text } = await (await post('/api/transcribe', { audio, mime: 'audio/mpeg', language: 'en' })).json(); sep.stt.push(performance.now() - t);
  t = performance.now(); const turn = await (await post('/api/turn', { kind: 'chat', message: text, name: 'Mio', tone: 'cheerful', language: 'en' })).json(); sep.turn.push(performance.now() - t);
  t = performance.now(); await (await post('/api/tts', { text: first(turn.text), tone: 'cheerful' })).arrayBuffer(); sep.tts.push(performance.now() - t);
  sep.total.push(performance.now() - t0);
  if (i === 0) console.log('heard:', JSON.stringify(text), '| said:', turn.text);
}
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  const r = await post('/api/talk', { audio, mime: 'audio/mpeg', language: 'en', name: 'Mio', tone: 'cheerful' });
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = ''; const seen = {};
  for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let k; while ((k = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, k)); buf = buf.slice(k + 1);
      for (const key of ['user', 'turn', 'audio']) if (key in m && !(key in seen)) { seen[key] = performance.now() - t0; one[key].push(seen[key]); } } }
  one.total.push(performance.now() - t0);
}
const show = (o) => Object.entries(o).map(([k, v]) => `${k}=${Math.round(med(v))}ms`).join(' ');
console.log('separate (median of ' + N + '):', show(sep)); console.log('talk     (median of ' + N + '):', show(one), '(times from request start)');
