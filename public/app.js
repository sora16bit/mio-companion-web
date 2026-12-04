// Mio: a screen-side AI companion. Perxona Presenter (Direct mode) renders her own VRM with her own motions;
// ElevenLabs gives her a voice; OpenAI looks at the screen the user chose to share.
// Pinned to the revision that "latest" pointed to on 2026-12-04, so a change on the CDN can't silently alter this app.
// To update: open .../connect/latest/widget/entry/presenter.js, copy the revision id it re-exports, and test.
const SDK = 'https://cdn.perxona.ai/asia/prod/revision/134c39b2d44f4c26fae8e39b1e05db62f9677b54/widget/entry/presenter.js';

// On high-DPI displays (200% scaling) the 3D canvas would render four times the pixels and feel heavy.
// The renderer reads devicePixelRatio, so report at most 1.5: still sharp, about half the work at 200%.
{
  const real = window.devicePixelRatio || 1;
  if (real > 1.5) {
    try { Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => 1.5 }); } catch { /* keep the real value */ }
  }
}

// The always-on-top mini window shows her while this tab is in the background. Browsers stop
// requestAnimationFrame in hidden tabs, which would freeze her, so while the mini window is open the
// animation frames come from that (visible) window instead. Installed before the SDK loads.
let miniWindow = null;
{
  const nativeRequest = window.requestAnimationFrame.bind(window);
  const pending = new Map();
  let sequence = 0;
  const schedule = (run) => {
    if (miniWindow && !miniWindow.closed && document.visibilityState === 'hidden') miniWindow.requestAnimationFrame(run);
    else nativeRequest(run);
  };
  window.requestAnimationFrame = (callback) => {
    const id = ++sequence;
    const run = (time) => { if (pending.delete(id)) callback(time ?? performance.now()); };
    pending.set(id, run);
    schedule(run);
    return id;
  };
  window.cancelAnimationFrame = (id) => { pending.delete(id); };
  // frames already waiting on the hidden tab would never fire: hand them to the other clock
  const reschedule = () => { for (const run of [...pending.values()]) schedule(run); };
  document.addEventListener('visibilitychange', reschedule);
  window.__rescheduleFrames = reschedule;
}
const $ = (id) => document.getElementById(id);
const presenter = $('presenter');
const stage = $('stage');
const video = $('screen');

const defaults = { name: 'Mio', tone: 'cheerful', language: 'en', talk: 'often', user: '', focus: '' };
// What she remembers between visits: a few short notes, kept in this browser only (never screens).
let memory = null;
try { memory = JSON.parse(localStorage.getItem('mio-memory') || 'null'); } catch { memory = null; }
const sessionNotes = [];
let shareStartedAt = 0;
let sessionRemarks = 0;
const recapItems = []; // { text, type } for the end-of-session card
let lastActiveAt = Date.now(); // last time anyone spoke
let lastCareAt = 0;
let savedThisVisit = false; // she counts a visit once, however many times it is saved
function remember(note) { sessionNotes.push(String(note).slice(0, 160)); if (sessionNotes.length > 6) sessionNotes.shift(); }
function saveMemory() {
  if (!sessionNotes.length) return;
  memory = { sessions: (memory?.sessions || 0) + (savedThisVisit ? 0 : 1), lastSeen: Date.now(), notes: sessionNotes.slice(-5) };
  savedThisVisit = true;
  try { localStorage.setItem('mio-memory', JSON.stringify({ sessions: memory.sessions, lastSeen: memory.lastSeen, notes: memory.notes })); } catch { /* storage blocked: she just will not remember */ }
}
window.addEventListener('pagehide', saveMemory);
let settings = { ...defaults, ...JSON.parse(localStorage.getItem('mio-settings') || '{}') };
let passcode = localStorage.getItem('mio-passcode') || '';
let ttsReady = false;
let avatarReady = false;
let avatarSettled = false; // loaded or failed: either way, stop waiting for her
let audioUnlocked = false;
const history = [];
let busy = false;
let speaking = false;
let recording = null;
let screenStream = null;
let lastRemark = '';
let lastRemarkAt = 0;
let lastSentSignature = null;
let previousSignature = null;
let firstGlance = false;
let userTurns = 0; // bumps whenever the user talks or types
const remarks = []; // her own recent unprompted remarks, so she does not repeat herself
let mini = null; // elements of the always-on-top mini window

const t = (en, ja) => (settings.language === 'ja' ? ja : en);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function status(text) { $('status').textContent = text; if (mini) mini.status.textContent = text; }
function renderName() {
  $('name-label').textContent = settings.name;
  $('message').placeholder = t(`Or type to ${settings.name}…`, `${settings.name}に文字で話しかける…`);
  $('talk-label').textContent = recording ? t('Listening… release to send', '聞いてるよ…離すと送信') : t('Hold to talk', '長押しで話す');
  $('share').textContent = screenStream ? t('Stop sharing', '共有を停止') : t('Share a screen', '画面を共有');
  renderShare();
  $('mini-button').textContent = miniWindow ? t('Close mini window', '小窓を閉じる') : t('Mini window ↗', '小窓で表示 ↗');
  if (mini) {
    mini.talkLabel.textContent = recording ? t('Listening…', '聞いてるよ…') : t('Hold to talk', '長押しで話す');
    mini.share.textContent = $('share').textContent;
    mini.pill.hidden = !screenStream;
    mini.talk.classList.toggle('on', Boolean(recording));
  }
  document.title = t(`${settings.name} — an AI companion who looks at your screen with you`, `${settings.name} — 画面を一緒に見てくれるAIコンパニオン`);
  document.documentElement.lang = settings.language;
  for (const el of document.querySelectorAll('[data-ja]')) { el.dataset.en ??= el.textContent; el.textContent = t(el.dataset.en, el.dataset.ja); }
  $('mini-button').title = t('Keep her on top of your other windows', '他のウィンドウの前面に表示します');
  $('share-label').textContent = t(`${settings.name} can see it`, `${settings.name}が見ています`);
  renderFooter();
  if (mini) {
    mini.pill.querySelector('span').textContent = $('share-label').textContent;
    mini.input.placeholder = $('message').placeholder;
    mini.toggle.title = mini.toggle.ariaLabel = t('Type to her / see the conversation', '文字で話す / 会話を見る');
    mini.send.ariaLabel = t('Send', '送信');
    mini.talk.ariaLabel = $('talk-label').textContent;
    miniWindow.document.title = settings.name;
    miniWindow.document.documentElement.lang = settings.language;
  }
}

let voiceKind = '';
function renderFooter() {
  const voice = voiceKind === 'elevenlabs' ? 'ElevenLabs' : voiceKind ? 'OpenAI' : '';
  $('foot').textContent = settings.language === 'ja'
    ? `Perxona Connect Kit（Directモード、独自VRM+モーション）で構築${voice ? ` · 音声: ${voice}` : ''} · 画面の理解: OpenAI。選んだ画面だけを使用し、画面は保存しません。`
    : `Built with Perxona Connect Kit (Direct mode, own VRM + motions)${voice ? ` · voice by ${voice}` : ''} · screen understanding by OpenAI. Only the screen you choose is used, and screens are never stored.`;
}

function log(role, text) {
  history.push({ role, text });
  const item = document.createElement('li');
  item.className = role;
  const who = document.createElement('b');
  who.textContent = role === 'user' ? t('You', 'あなた') : settings.name;
  item.append(who, document.createTextNode(text));
  $('log').prepend(item);
  // stream-style feed on the stage: lines stack up at the lower left instead of covering her, and can be scrolled back
  const feed = $('feed');
  const line = item.cloneNode(true);
  feed.append(line);
  while (feed.children.length > 60) feed.firstElementChild.remove();
  feed.scrollTop = feed.scrollHeight;
  setTimeout(() => line.classList.add('old'), 16_000);
  if (mini?.feed) {
    const small = mini.feed.ownerDocument.importNode(item, true);
    mini.feed.append(small);
    while (mini.feed.children.length > 40) mini.feed.firstElementChild.remove();
    mini.feed.scrollTop = mini.feed.scrollHeight;
    setTimeout(() => small.classList.add('old'), 16_000);
  }
  if (mini) { mini.log.prepend(mini.log.ownerDocument.importNode(item, true)); mini.log.scrollTop = 0; if (role === 'user') mini.last.textContent = `${t('You', 'あなた')}: ${text}`; }
  for (const list of [$('log'), mini?.log]) while (list && list.children.length > 80) list.lastElementChild.remove();
  if (history.length > 200) history.splice(0, history.length - 200);
}

let captionTimer = 0;
function caption(text) {
  const el = $('caption');
  const targets = [el, mini?.caption].filter(Boolean);
  for (const target of targets) { target.textContent = text; target.classList.toggle('on', Boolean(text)); }
  clearTimeout(captionTimer);
  if (text) captionTimer = setTimeout(() => { for (const target of [el, mini?.caption].filter(Boolean)) target.classList.remove('on'); }, Math.max(4000, text.length * 90));
}

/** A sentence the user can act on, for the errors they can do something about. */
function explain(error) {
  const code = error?.message || '';
  if (code === 'rate_limited') return t('Too many requests from this network right now. Give her a minute and try again.', 'この回線からのリクエストが多すぎます。1分ほど待ってからもう一度。');
  if (code === 'bad_passcode') return t('The passcode stopped working. Please enter it again.', '合言葉が無効になりました。もう一度入力してください。');
  if (code === 'TimeoutError' || /timed out|aborted/i.test(code)) return t('The connection is slow. Try again.', '通信が遅いようです。もう一度試してください。');
  return t(`Something went wrong (${code})`, `うまくいきませんでした (${code})`);
}

async function api(path, body, binary = false) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(32_000), // never leave her stuck waiting on a dead connection
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    if (detail.error === 'bad_passcode') {
      // the passcode stopped working mid-session: ask for it again instead of failing silently
      passcode = '';
      localStorage.removeItem('mio-passcode');
      const gateDialog = $('gate');
      if (!gateDialog.open) gateDialog.showModal();
    }
    throw new Error(detail.error || `http_${response.status}`);
  }
  return binary ? response.arrayBuffer() : response.json();
}

// ---------------------------------------------------------------- avatar
async function loadAvatar() {
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.type = 'module'; script.src = SDK; script.onload = resolve; script.onerror = reject;
    document.head.append(script);
  });
  await customElements.whenDefined('sv-presenter');
  const [avatar, ...clips] = await Promise.all(['/mio.vrm', ...['idle', 'idle_look', 'idle_sway', 'talking', 'talking_both', 'listening']
    .map((name) => `/motions/${name}.vrma`)].map((url) => fetch(url).then((r) => r.blob())));
  const vrma = (blob) => new Blob([blob], { type: 'model/gltf-binary' });
  const [idle, look, sway, talk1, talk2, listen] = clips.map(vrma);
  const scene = await backdrop();
  const result = await presenter.initializeDirectWithBlobs({
    avatar: new Blob([avatar], { type: 'model/gltf-binary' }), scene, gender: 'female', headsTall: 6,
    motions: { idle: [idle, look, idle, sway], talking: [talk1, talk2], listening: [listen] },
  });
  const head = presenter.getBoneTransform?.('head');
  if (!result?.success || !head) throw new Error('avatar_failed');
  const [x, y, z] = head.position;
  presenter.setCameraOrbit?.({ target: { point: [x, y - 0.07, z] }, distance: 1.2, yaw: 0, pitch: 2, fov: 30 }); // bust shot with headroom, chest to just above the head
  fade('relaxed', 0.2, 0);
  await sleep(1200); // let the SDK's own loading ring fade before revealing her
  avatarReady = true;
  stage.dataset.booting = 'false';
  audioUnlocked = false;
  void unlockAudio(); // the passcode click may have come before the SDK existed
}

// Her room at the visitor's real hour, painted once with canvas 2D (no assets). The SDK wraps this image around the
// camera, so the stage only shows its middle (about x 400..880, y 195..365 of 1280x720) stretched ~2x wide and ~3.4x
// tall. So the room is designed in "stage space" (944x575, the main stage) and mapped through one transform. Everything
// is soft and low contrast: her face stays the sharpest thing, the area behind her head and the caption zone stay calm.
// `?hour=N` overrides the clock for previews.
async function backdrop() {
  const canvas = document.createElement('canvas');
  canvas.width = 1280; canvas.height = 720;
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const q = new URLSearchParams(location.search).get('hour');
  // Night is her hour (she is a night owl) and the only palette checked on screen so far; the others stay
  // reachable with ?hour=N until they have been reviewed.
  const hour = q !== null && q !== '' && Number.isFinite(Number(q)) ? Number(q) : 22;
  const P = hour >= 5 && hour < 8 ? { // dawn
    wallTop: '#575071', wallBot: '#7a6468', skyTop: '#7a82b4', skyBot: '#f2bb9c', lamp: '#ffc98a', lampA: 0.3, sun: '#ffe2b8', dim: 0.5, night: false }
    : hour >= 8 && hour < 16 ? { // day
    wallTop: '#66748c', wallBot: '#85838a', skyTop: '#8fbbe0', skyBot: '#dcebf2', lamp: '#ffe6b0', lampA: 0.16, sun: '#fff4cc', dim: 0.5, night: false }
    : hour >= 16 && hour < 20 ? { // sunset
    wallTop: '#54456a', wallBot: '#785860', skyTop: '#665f9c', skyBot: '#f4905f', lamp: '#ffb877', lampA: 0.34, sun: '#ffc27a', dim: 0.55, night: false }
    : { // night
    wallTop: '#262c52', wallBot: '#363250', skyTop: '#0e1535', skyBot: '#2c3a74', lamp: '#ffb468', lampA: 0.4, sun: '#e8ecff', dim: 0.6, night: true };
  const lin = (x0, y0, x1, y1, stops) => { const gr = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([o, c]) => gr.addColorStop(o, c)); return gr; };
  const blur = (px) => { try { g.filter = px ? `blur(${px}px)` : 'none'; } catch { /* unsupported: details stay crisp but faint */ } };
  const rr = (x, y, rw, rh, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + rw, y, x + rw, y + rh, r); g.arcTo(x + rw, y + rh, x, y + rh, r); g.arcTo(x, y + rh, x, y, r); g.arcTo(x, y, x + rw, y, r); g.closePath(); };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // far wall everywhere (in case the stage shows more than the middle), then switch to stage space
  g.fillStyle = lin(0, 0, 0, h, [[0, P.wallTop], [1, P.wallBot]]); g.fillRect(0, 0, w, h);
  g.save(); g.translate(640, 278); g.scale(1 / 1.98, 1 / 3.4); g.translate(-472, -287);
  const SW = 944, SH = 575, X0 = -400, Y0 = -400; // stage space, with margin
  g.fillStyle = lin(0, 0, 0, SH, [[0, P.wallTop], [1, P.wallBot]]); g.fillRect(X0, Y0, SW + 800, SH + 800);

  // window, right of her shoulder, below the UI card
  const wx = 735, wy = 128, ww = 170, wh = 215;
  blur(2);
  g.save(); rr(wx, wy, ww, wh, 12); g.clip();
  g.fillStyle = lin(0, wy, 0, wy + wh, [[0, P.skyTop], [1, P.skyBot]]); g.fillRect(wx, wy, ww, wh);
  if (P.night) {
    for (let i = 0; i < 34; i++) { const sx = wx + 8 + rnd() * (ww - 16), sy = wy + 8 + rnd() * (wh * 0.72), r = 0.9 + rnd() * 1.5;
      g.fillStyle = `rgba(235,240,255,${0.4 + rnd() * 0.5})`; g.beginPath(); g.arc(sx, sy, r, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#e9ecff'; g.beginPath(); g.arc(wx + 118, wy + 52, 15, 0, Math.PI * 2); g.fill(); // crescent moon
    g.fillStyle = P.skyTop; g.beginPath(); g.arc(wx + 125, wy + 47, 13, 0, Math.PI * 2); g.fill();
  } else {
    const low = hour >= 16 && hour < 20 || hour < 8, sy0 = low ? wy + wh - 30 : wy + 60;
    const sg = g.createRadialGradient(wx + 105, sy0, 3, wx + 105, sy0, 95);
    sg.addColorStop(0, P.sun); sg.addColorStop(1, '#ffffff00'); g.fillStyle = sg; g.fillRect(wx, wy, ww, wh);
    g.fillStyle = 'rgba(255,255,255,0.4)'; for (const [cx, cy, cw] of [[wx + 45, wy + 60, 40], [wx + 115, wy + 95, 30]]) { g.beginPath(); g.ellipse(cx, cy, cw, 8, 0, 0, Math.PI * 2); g.fill(); }
  }
  g.fillStyle = P.night ? 'rgba(8,10,28,0.55)' : 'rgba(70,64,100,0.35)'; // distant rooftops
  for (let i = 0, x = wx; x < wx + ww; i++) { const bw = 20 + (i * 17) % 18, bh = 22 + (i * 29) % 36; g.fillRect(x, wy + wh - bh, bw, bh); x += bw + 2; }
  g.restore();
  g.strokeStyle = 'rgba(34,28,44,0.55)'; g.lineWidth = 7; rr(wx, wy, ww, wh, 12); g.stroke();
  g.lineWidth = 4; g.beginPath(); g.moveTo(wx + ww / 2, wy); g.lineTo(wx + ww / 2, wy + wh); g.moveTo(wx, wy + wh * 0.5); g.lineTo(wx + ww, wy + wh * 0.5); g.stroke();
  g.fillStyle = 'rgba(34,28,44,0.5)'; g.fillRect(wx - 10, wy + wh + 2, ww + 20, 8); // sill
  g.fillStyle = 'rgba(24,38,40,0.55)'; // plant on the sill
  for (let i = 0; i < 7; i++) { g.save(); g.translate(wx + 22, wy + wh); g.rotate(-0.9 + i * 0.3); g.beginPath(); g.ellipse(0, -28, 7, 24, 0, 0, Math.PI * 2); g.fill(); g.restore(); }
  g.fillStyle = 'rgba(46,34,36,0.6)'; rr(wx + 8, wy + wh - 12, 28, 16, 4); g.fill();

  // shelf line and a mug, low on the left
  blur(2);
  g.fillStyle = 'rgba(24,18,30,0.4)'; g.fillRect(36, 392, 210, 6);
  const cols = ['rgba(130,100,120,0.45)', 'rgba(100,120,140,0.45)', 'rgba(150,120,100,0.45)', 'rgba(110,130,110,0.45)'];
  for (let i = 0; i < 6; i++) { const bh = 36 + (i * 13) % 20; g.fillStyle = cols[i % 4]; g.fillRect(52 + i * 14, 392 - bh, 11, bh); }
  g.fillStyle = 'rgba(200,160,130,0.45)'; rr(180, 370, 24, 22, 4); g.fill();

  // lamp on the left: warm pool of light on the wall, then the shade
  blur(6);
  const lg = g.createRadialGradient(95, 215, 4, 95, 215, 300);
  lg.addColorStop(0, P.lamp); lg.addColorStop(1, '#ffffff00');
  g.globalAlpha = P.lampA * 1.7; g.fillStyle = lg; g.fillRect(-200, -200, 640, 900); g.globalAlpha = 1;
  blur(2);
  g.fillStyle = 'rgba(26,20,26,0.5)'; g.fillRect(91, 268, 7, 100);
  g.fillStyle = P.lamp; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(62, 268); g.lineTo(128, 268); g.lineTo(114, 222); g.lineTo(76, 222); g.closePath(); g.fill(); g.globalAlpha = 1;

  // soft string-light bokeh at the sides (inside the mini window's centre crop, but never behind her head)
  blur(5);
  for (const [bx, by, br] of [[262, 150, 16], [292, 215, 11], [250, 290, 13], [686, 175, 13], [662, 250, 10], [700, 330, 14]]) {
    g.fillStyle = P.lamp; g.globalAlpha = P.night ? 0.2 : 0.1; g.beginPath(); g.arc(bx, by, br, 0, Math.PI * 2); g.fill(); }
  g.globalAlpha = 1; blur(0);

  // bottom scrim keeps the caption zone dark and quiet; gentle lift behind her; vignette at the edges
  g.fillStyle = lin(0, SH * 0.6, 0, SH, [[0, 'rgba(14,12,26,0)'], [1, 'rgba(14,12,26,0.6)']]); g.fillRect(X0, SH * 0.6, SW + 800, SH);
  const calm = g.createRadialGradient(472, 230, 30, 472, 230, 300);
  calm.addColorStop(0, 'rgba(255,230,205,0.08)'); calm.addColorStop(1, 'rgba(255,230,205,0)'); g.fillStyle = calm; g.fillRect(0, 0, SW, SH);
  const vg = g.createRadialGradient(472, 287, 200, 472, 287, 560);
  vg.addColorStop(0, 'rgba(10,8,22,0)'); vg.addColorStop(1, 'rgba(10,8,22,0.4)'); g.fillStyle = vg; g.fillRect(X0, Y0, SW + 800, SH + 800);
  g.restore();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

// Expression and gaze weights ease toward their targets (one shared loop, running only while something moves)
// instead of jumping, so her face never snaps. Every weight has at most one tween: a newer one replaces the older.
const faceNow = new Map(); // name -> weight last sent to the avatar
const faceTweens = new Map(); // name -> { from, to, start, duration }
let faceFrame = 0;
const ease = (x) => x * x * (3 - 2 * x);
function faceTick(now) {
  faceFrame = 0;
  for (const [name, tween] of faceTweens) {
    const k = tween.duration > 0 ? Math.min(1, (now - tween.start) / tween.duration) : 1;
    const value = tween.from + (tween.to - tween.from) * ease(k);
    faceNow.set(name, value);
    presenter.setExpressionWeight?.(name, value);
    if (k >= 1) faceTweens.delete(name);
  }
  if (faceTweens.size) faceFrame = requestAnimationFrame(faceTick);
}
function fade(name, to, duration = 260) {
  const from = faceNow.get(name) ?? 0;
  if (Math.abs(from - to) < 0.002 && !faceTweens.has(name)) return;
  faceTweens.set(name, { from, to, start: performance.now(), duration });
  if (!faceFrame) faceFrame = requestAnimationFrame(faceTick);
}

// Explicit gaze (from the rest of the app) plus a small idle offset layered on top by the living-face block below.
let gazeBase = { x: 0, y: 0 };
let gazeOffset = { x: 0, y: 0 };
let gazeExplicitAt = 0;
function applyGaze(duration = 320) {
  const x = gazeBase.x + gazeOffset.x, y = gazeBase.y + gazeOffset.y;
  fade('attentionLeft', Math.min(1, Math.max(0, -x)), duration); fade('attentionRight', Math.min(1, Math.max(0, x)), duration);
  fade('attentionUp', Math.min(1, Math.max(0, -y)), duration); fade('attentionDown', Math.min(1, Math.max(0, y)), duration);
}
/** Where she looks: (0, 0) is at the user; x > 0 is toward the shared screen beside her. An explicit call cancels the idle offset. */
function lookAt(x, y) {
  gazeBase = { x, y }; gazeOffset = { x: 0, y: 0 }; gazeExplicitAt = performance.now();
  applyGaze(260);
}

let expressionTimer = 0;
function expression(emotion) {
  const target = { joy: 'happy', concerned: 'sad', surprised: 'surprised' }[emotion] || 'relaxed';
  // on this model `happy` squints the eyes shut, so joy is mostly the open-eyed `relaxed` smile with a touch of `happy`
  const weights = { happy: { happy: 0.1, relaxed: 0.22 }, sad: { sad: 0.3 }, surprised: { surprised: 0.35 }, relaxed: { relaxed: 0.2 } }[target];
  for (const name of ['happy', 'sad', 'surprised', 'relaxed']) fade(name, weights[name] ?? 0, 240);
  clearTimeout(expressionTimer); // a late reset from an earlier reply must never override this one
  expressionTimer = setTimeout(() => {
    for (const name of ['happy', 'sad', 'surprised']) fade(name, 0, 400);
    fade('relaxed', 0.2, 400);
  }, 4200);
}

// ---- living face
// The SDK does not blink in Direct mode (checked: no closed eyes in 12 s of 20 fps capture), so blinks, idle eye drift and
// soft smiles on state changes are driven here with timers only; nothing runs per frame except fade()'s own tween.
// Every temporary weight is restored by a timer that is always scheduled together with the change itself.
const REST_RELAXED = 0.2;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// DISABLED 2026-11-28: on a real GPU her eyes stayed shut and sometimes vanished (blink stacking on the smile shapes).
// Kept in the code for a proper fix after the event; nothing in this block runs while this returns false.
const faceLive = () => false;
const rand = (a, b) => a + Math.random() * (b - a);
let faceState = '';
let quietSince = performance.now(); // last time she was listening, speaking or thinking
let blinkTimer = 0, blinkOpenTimer = 0;

function blinkOnce(sleepy) {
  if (!faceLive()) return;
  const closed = Math.max(faceNow.get('happy') ?? 0, faceTweens.get('happy')?.to ?? 0) > 0.3; // already squinting
  if (closed) return;
  fade('blink', 1, sleepy ? 150 : 70);
  clearTimeout(blinkOpenTimer);
  blinkOpenTimer = setTimeout(() => fade('blink', 0, sleepy ? 220 : 110), sleepy ? 260 : 90); // close ~120 ms, hold, reopen; always reopened
}
function scheduleBlink() {
  clearTimeout(blinkTimer);
  blinkTimer = setTimeout(() => {
    if (faceLive()) {
      const sleepy = faceState === '' && performance.now() - quietSince > 90000 && Math.random() < 0.6;
      blinkOnce(sleepy);
      if (!sleepy && Math.random() < 0.15) setTimeout(() => blinkOnce(false), 230); // occasional double blink
    }
    scheduleBlink();
  }, rand(2000, 6000));
}

let smileTimer = 0;
function softSmile(strength = 0.5) {
  if (reducedMotion.matches || !faceLive()) return;
  const emotionActive = ['happy', 'sad', 'surprised'].some((n) => Math.max(faceNow.get(n) ?? 0, faceTweens.get(n)?.to ?? 0) > 0.05);
  if (emotionActive) return; // an explicit emotion from expression() wins
  fade('relaxed', strength, 500);
  clearTimeout(smileTimer);
  smileTimer = setTimeout(() => {
    const stillEmotion = ['happy', 'sad', 'surprised'].some((n) => Math.max(faceNow.get(n) ?? 0, faceTweens.get(n)?.to ?? 0) > 0.05);
    if (!stillEmotion) fade('relaxed', REST_RELAXED, 900);
  }, 2200);
}

let gazeTimer = 0, gazeBackTimer = 0;
function gazeOffsetTo(x, y, duration) {
  gazeOffset = { x, y };
  applyGaze(duration);
}
function scheduleGaze() {
  clearTimeout(gazeTimer);
  gazeTimer = setTimeout(() => {
    const free = faceLive() && !reducedMotion.matches && performance.now() - gazeExplicitAt > 2500 && gazeBase.x === 0 && gazeBase.y === 0;
    if (free && (faceState === '' || faceState === 'speaking') && Math.random() < 0.55) {
      const amp = faceState === 'speaking' ? 0.5 : 1;
      const x = rand(0.12, 0.28) * (Math.random() < 0.5 ? -1 : 1) * amp, y = rand(-0.12, 0.1) * amp;
      gazeOffsetTo(x, y, 280);
      if (Math.random() < 0.25) blinkOnce(false); // people often blink as they shift their eyes
      clearTimeout(gazeBackTimer);
      gazeBackTimer = setTimeout(() => { if (performance.now() - gazeExplicitAt > 300) gazeOffsetTo(0, 0, 420); }, rand(700, 1600));
    }
    scheduleGaze();
  }, rand(2500, 6500));
}

function onFaceState(state) {
  const previous = faceState;
  faceState = state;
  if (state) quietSince = performance.now();
  if (!faceLive() || reducedMotion.matches) return;
  clearTimeout(gazeBackTimer);
  const yielded = performance.now() - gazeExplicitAt < 2500 || gazeBase.x !== 0 || gazeBase.y !== 0; // a glance at the screen is in progress
  if (!yielded) {
    if (state === 'thinking') gazeOffsetTo(-0.22, -0.22, 500); // up and a little away while she thinks
    else gazeOffsetTo(0, 0, 350); // steady on the user while listening, speaking or idle
  }
  if (state === 'listening') softSmile(0.5);
  else if (previous === 'speaking' && state !== 'speaking') softSmile(0.45);
}

function startLivingFace() {
  scheduleBlink();
  scheduleGaze();
  new MutationObserver(() => onFaceState(stage.dataset.state || '')).observe(stage, { attributes: true, attributeFilter: ['data-state'] });
  reducedMotion.addEventListener?.('change', () => { if (reducedMotion.matches) { clearTimeout(smileTimer); gazeOffsetTo(0, 0, 300); fade('relaxed', REST_RELAXED, 400); } });
}
startLivingFace();

// ---------------------------------------------------------------- voice
let finished = null;
presenter.addEventListener('ALL_PERFORMANCE_FINISHED', () => { finished?.(); finished = null; });
let speechGeneration = 0;
/** A short acknowledgement played the moment the user lets go of the talk button, cached once. */
let fillers = [];
let fillerPlaying = null;
async function prepareFillers() {
  if (fillers.length || !ttsReady) return;
  const lines = settings.language === 'ja' ? ['うん、', 'えっとね、'] : ['Hmm,', 'Okay,'];
  const clips = await Promise.all(lines.map((text) => api('/api/tts', { text, tone: settings.tone }, true).then((audio) => ({ audio, text })).catch(() => null)));
  fillers = clips.filter(Boolean);
}
function playFiller() {
  if (!fillers.length || !avatarReady || speaking) return;
  const { audio, text } = fillers[Math.floor(Math.random() * fillers.length)];
  fillerPlaying = playClip(audio.slice(0), text).catch(() => {});
}

function sentences(text) {
  const parts = text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [text];
  const out = [];
  for (const part of parts.map((p) => p.trim()).filter(Boolean)) {
    if (out.length && (out[out.length - 1].length < 14 || part.length < 10)) out[out.length - 1] += ' ' + part;
    else out.push(part);
  }
  return out;
}

async function playClip(audio, text) {
  const done = new Promise((resolve) => { finished = resolve; setTimeout(resolve, 30_000); });
  const result = await presenter.presentDirect({ audio, displayText: text, presentationScript: text, motions: [] });
  if (!result?.success) { finished = null; return; }
  await done;
}

function stopSpeaking() {
  speechGeneration += 1;
  speechSynthesis.cancel();
  presenter.interruptPresentation?.();
  finished?.(); // an interrupted clip never reports that it finished
  finished = null;
  fillerPlaying = null;
  speaking = false;
}

/** `first` (optional): { part, promise } where promise resolves to the already-requested audio of the first sentence, or null. */
async function say(text, emotion = 'neutral', first = null) {
  if (!text) return;
  const parts = sentences(text);
  const voiced = ttsReady && avatarReady;
  // request the first sentence's voice right away; the acknowledgement filler must never delay the answer
  let next = null;
  if (voiced) {
    const preloaded = first && first.part === parts[0] ? first.promise : null;
    next = Promise.resolve(preloaded).then((audio) => audio || api('/api/tts', { text: parts[0], tone: settings.tone, emotion }, true));
    next.catch(() => {});
  }
  if (fillerPlaying) await Promise.race([fillerPlaying, sleep(200)]); // let a nearly finished "Hmm," end, but never wait long
  stopSpeaking();
  const generation = speechGeneration;
  speaking = true;
  log('mio', text);
  caption(voiced ? parts[0] : text);
  if (avatarReady) { expression(emotion); lookAt(0, 0); }
  try {
    if (voiced) {
      for (let i = 0; i < parts.length; i++) {
        const audio = await next;
        if (generation !== speechGeneration) return;
        if (i + 1 < parts.length) next = api('/api/tts', { text: parts[i + 1], tone: settings.tone, emotion }, true);
        if (i > 0) caption(parts[i]); // show only the sentence she is saying now
        await playClip(audio, parts[i]);
        if (generation !== speechGeneration) return;
      }
    } else {
      await browserVoice(text, generation);
    }
  } catch (error) {
    console.warn('speech failed', error);
    await browserVoice(text, generation);
  } finally {
    if (generation === speechGeneration) speaking = false;
  }
}

/** Fallback without ElevenLabs: the browser's voice, with a simple mouth flap. */
function browserVoice(text, generation) {
  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = settings.language === 'ja' ? 'ja-JP' : 'en-US';
    const voice = speechSynthesis.getVoices().find((v) => v.lang.startsWith(utterance.lang.slice(0, 2)) && /female|aria|jenny|nanami|zira|samantha/i.test(v.name));
    if (voice) utterance.voice = voice;
    utterance.rate = 1.05; utterance.pitch = 1.15;
    let flap = 0;
    const timer = setInterval(() => { presenter.setExpressionWeight?.('aa', (flap++ % 3) === 2 ? 0.1 : 0.55); }, 110);
    const end = () => { clearInterval(timer); presenter.setExpressionWeight?.('aa', 0); resolve(); };
    utterance.onend = end; utterance.onerror = end;
    if (generation !== speechGeneration) return end();
    speechSynthesis.speak(utterance);
  });
}

// ---------------------------------------------------------------- screen
// Scratch canvases are reused: allocating a new one every 1.5 s churned memory and, for the 32x18 signature,
// kept the readback on the GPU path. The tiny one is flagged for frequent readback.
const scratch = new Map();
function sample(width, height) {
  if (!video.videoWidth) return null;
  const key = `${width}x${height}`;
  let canvas = scratch.get(key);
  if (!canvas) {
    if (scratch.size > 3) scratch.clear(); // the shared screen was resized: drop the stale sizes
    canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d', { willReadFrequently: width * height <= 1024, alpha: false });
    scratch.set(key, canvas);
  }
  canvas.getContext('2d').drawImage(video, 0, 0, width, height);
  return canvas;
}

const SIG_W = 32, SIG_H = 18;
function signature() {
  const canvas = sample(SIG_W, SIG_H);
  if (!canvas) return null;
  const data = canvas.getContext('2d').getImageData(0, 0, SIG_W, SIG_H).data;
  const out = new Uint8Array(SIG_W * SIG_H); // a fresh array: callers keep it to compare against the next one
  for (let i = 0; i < out.length; i++) out[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
  return out;
}

const changedTiles = (a, b) => {
  if (!a || !b) return SIG_W * SIG_H;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 22) n++;
  return n;
};

function frameJpeg() {
  if (!video.videoWidth) return '';
  const scale = Math.min(1, 1280 / video.videoWidth);
  const canvas = sample(Math.round(video.videoWidth * scale), Math.round(video.videoHeight * scale));
  return canvas ? canvas.toDataURL('image/jpeg', 0.78) : '';
}

let pickerOpen = false;
let sharePaused = false; // her unprompted remarks are paused; the share and chat keep working
let looking = false;
let lastGlanceAt = 0; // last request to /api/turn for an observation
let changeSeenAt = 0; // when the screen first differed from what she last saw
let miniOpened = false;
// ---- sample screen: lets someone try her without sharing anything of their own
let sampleTimer = 0;
function drawSample(g, index, tick) {
  const W = 1280, H = 720;
  const text = (value, x, y, font, color, align = 'left') => { g.font = font; g.fillStyle = color; g.textAlign = align; g.fillText(value, x, y); };
  const box = (x, y, w, h, color, radius = 18) => { g.fillStyle = color; g.beginPath(); g.roundRect(x, y, w, h, radius); g.fill(); };
  if (index === 0) { // two poster drafts: asks for an opinion
    g.fillStyle = '#f3f1ec'; g.fillRect(0, 0, W, H);
    text('Poster draft v3 — which one should I print?', 60, 78, '600 34px Segoe UI, sans-serif', '#222');
    box(90, 120, 500, 540, '#e8590c'); box(690, 120, 500, 540, '#1c3d7a');
    for (const [x, ink] of [[340, '#fff7e6'], [940, '#e6f0ff']]) {
      text('SUMMER', x, 300, '800 76px Segoe UI, sans-serif', ink, 'center'); text('NIGHT MARKET', x, 372, '800 54px Segoe UI, sans-serif', ink, 'center');
      text('Sat 9 Aug · 7pm · Riverside Park', x, 440, '500 24px Segoe UI, sans-serif', ink, 'center'); text('food · music · crafts', x, 590, '500 26px Segoe UI, sans-serif', ink, 'center');
    }
    text('A', 120, 170, '800 40px Segoe UI, sans-serif', '#fff'); text('B', 720, 170, '800 40px Segoe UI, sans-serif', '#fff');
  } else if (index === 1) { // code with an off-by-one bug and its error
    g.fillStyle = '#1e1e2e'; g.fillRect(0, 0, W, H); box(0, 0, W, 48, '#181825', 0);
    text('cart.js — checkout-app', 24, 32, '500 18px Consolas, monospace', '#a6adc8');
    const lines = ['function cartTotal(items) {', '  let total = 0;', '  for (let i = 0; i <= items.length; i++) {', '    total += items[i].price * items[i].qty;', '  }', '  return total;', '}', '', "console.log(cartTotal([{ price: 4, qty: 2 }]));"];
    lines.forEach((line, i) => { text(String(i + 1).padStart(2), 30, 110 + i * 40, '22px Consolas, monospace', '#585b70'); text(line, 84, 110 + i * 40, '22px Consolas, monospace', i === 2 ? '#f9e2af' : '#cdd6f4'); });
    box(40, 510, 1200, 160, '#3b1d26', 12);
    text("TypeError: Cannot read properties of undefined (reading 'price')", 64, 566, '600 24px Consolas, monospace', '#f38ba8');
    text('    at cartTotal (cart.js:4:24)', 64, 610, '22px Consolas, monospace', '#eba0ac');
  } else if (index === 2) { // a retro boss fight going badly
    g.fillStyle = '#12061f'; g.fillRect(0, 0, W, H);
    text('LEVEL 3 — DRAGON KEEP', W / 2, 100, '800 44px Consolas, monospace', '#ffd166', 'center');
    box(240, 180, 800, 44, '#3a2a4f', 8); box(240, 180, 96, 44, '#ef476f', 8); text('HP  12 / 100', W / 2, 212, '700 24px Consolas, monospace', '#fff', 'center');
    text('🐉', W / 2, 430, '180px Segoe UI Emoji, sans-serif', '#fff', 'center');
    text('The dragon is charging its fire breath…', W / 2, 540, '600 30px Consolas, monospace', '#f8f8f2', 'center');
    text('Potions: 0     ▶ Attack    Defend    Run', W / 2, 630, '500 26px Consolas, monospace', '#a6e3a1', 'center');
  } else { // a weekend plan with a budget problem
    g.fillStyle = '#fffdf7'; g.fillRect(0, 0, W, H);
    text('Weekend in Kyoto — plan', 70, 96, '700 42px Segoe UI, sans-serif', '#2d2a26');
    const rows = [['☑', 'Shinkansen tickets', '¥27,000'], ['☑', 'Ryokan near Gion (1 night)', '¥32,000'], ['☐', 'Fushimi Inari at sunrise', 'free'], ['☐', 'Kaiseki dinner for two', '¥24,000'], ['☐', 'Tea ceremony class', '¥9,000']];
    rows.forEach(([mark, label, price], i) => { text(mark, 80, 190 + i * 70, '34px Segoe UI Symbol, sans-serif', '#2d2a26'); text(label, 140, 190 + i * 70, '30px Segoe UI, sans-serif', '#2d2a26'); text(price, 1180, 190 + i * 70, '30px Segoe UI, sans-serif', '#2d2a26', 'right'); });
    box(70, 560, 1140, 90, '#ffe3e3', 14); text('Budget ¥80,000   ·   Planned ¥92,000   ·   Over by ¥12,000', W / 2, 616, '700 30px Segoe UI, sans-serif', '#c92a2a', 'center');
  }
  // a small ticking clock keeps frames flowing (a still canvas sends none) without counting as a change
  g.fillStyle = '#00000055'; g.fillRect(W - 150, H - 40, 150, 40);
  text(`sample · ${String(tick % 60).padStart(2, '0')}`, W - 14, H - 13, '16px Consolas, monospace', '#ffffffcc', 'right');
}

/** A built-in screen for people who would rather not share their own: four scenes she can react to. */
async function startSample() {
  if (screenStream) stopShare(false, true);
  const canvas = document.createElement('canvas');
  canvas.width = 1280; canvas.height = 720;
  const g = canvas.getContext('2d');
  let tick = 0;
  const draw = () => { drawSample(g, Math.floor(tick / 28) % 4, tick); tick += 1; }; // a new scene every 14 s
  draw();
  const stream = canvas.captureStream(5);
  await beginShare(stream);
  sampleTimer = setInterval(draw, 500);
  status(t('Sample screen: four scenes, a new one every 14 seconds.', 'サンプル画面：4つの場面が14秒ごとに切り替わります。'));
}

const surfaceName = () => {
  if (sampleTimer) return t('a sample screen', 'サンプル画面');
  const kind = screenStream?.getVideoTracks()[0]?.getSettings?.().displaySurface;
  return { browser: t('a browser tab', 'ブラウザのタブ'), window: t('a window', 'ウィンドウ'), monitor: t('your whole screen', '画面全体') }[kind] || t('your screen', 'あなたの画面');
};

async function toggleShare() {
  if (screenStream) return stopShare();
  if (pickerOpen) return;
  if (!navigator.mediaDevices?.getDisplayMedia) {
    status(t('Screen sharing needs a desktop browser (Chrome or Edge). You can still talk to her.', '画面共有はPCのChromeかEdgeで使えます。会話はこのままできます。'));
    return;
  }
  pickerOpen = true;
  let stream;
  try {
    // Friendlier picker: skip Mio's own tab (pointless), allow switching, no audio, modest size and rate
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 }, width: { max: 1920 }, height: { max: 1080 } }, audio: false,
      selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: 'exclude', monitorTypeSurfaces: 'include',
    });
  } catch (error) {
    pickerOpen = false;
    // closing the picker is a normal choice, not an error
    if (!['NotAllowedError', 'AbortError'].includes(error?.name)) status(t(`Could not start sharing (${error?.name || 'error'})`, `共有を開始できませんでした (${error?.name || 'error'})`));
    else status(t('No screen shared. Click "Share a screen" whenever you are ready.', '共有はキャンセルされました。準備ができたらもう一度どうぞ。'));
    return;
  }
  pickerOpen = false;
  await beginShare(stream);
}

/** Everything that happens once there is something to look at (a real share or the built-in sample screen). */
async function beginShare(stream) {
  shareStartedAt = Date.now(); sessionRemarks = 0; recapItems.length = 0; $('recap').hidden = true; lastCareAt = Date.now();
  screenStream = stream;
  video.srcObject = stream;
  $('share-preview').srcObject = stream;
  stream.getVideoTracks()[0].addEventListener('ended', () => { if (screenStream === stream) stopShare(true); }); // browser's own "Stop sharing" bar
  $('share-pill').hidden = false;
  lastSentSignature = null; previousSignature = null; changeSeenAt = 0;
  lastRemarkAt = 0; lastGlanceAt = 0;
  sharePaused = false;
  looking = settings.talk !== 'asked';
  firstGlance = settings.talk !== 'asked'; // she comments on the newly shared screen as soon as she is free
  status(t('Sharing started', '共有を開始しました'));
  renderName();
  await video.play().catch(() => {});
}

function stopShare(fromBrowser = false, quiet = false) {
  // what the time together added up to, said out loud: the measurable part of having her around
  const seconds = shareStartedAt ? (Date.now() - shareStartedAt) / 1000 : 0;
  if (screenStream && !quiet && seconds > 25) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    const summary = t(`${minutes} min together · ${sessionRemarks} thing${sessionRemarks === 1 ? '' : 's'} she noticed`, `いっしょに${minutes}分 · 気づいたこと${sessionRemarks}件`);
    setTimeout(() => { status(summary); void say(t(`That was ${minutes} minute${minutes === 1 ? '' : 's'} together${sessionRemarks ? `, and I spotted ${sessionRemarks} thing${sessionRemarks === 1 ? '' : 's'} for you` : ''}. Nice work${settings.user ? `, ${settings.user}` : ''}. I'm here whenever you want company.`, `いっしょに${minutes}分だったね${sessionRemarks ? `。${sessionRemarks}個、気づいたこと伝えられたよ` : ''}。おつかれさま${settings.user ? `、${settings.user}` : ''}。また声かけてね。`), 'joy'); }, 300);
  }
  if (screenStream && !quiet && seconds > 25) showRecap(Math.max(1, Math.round(seconds / 60)));
  shareStartedAt = 0;
  saveMemory();
  clearInterval(sampleTimer); sampleTimer = 0;
  screenStream?.getTracks().forEach((track) => track.stop());
  screenStream = null;
  video.srcObject = null;
  $('share-preview').srcObject = null;
  $('share-pill').hidden = true;
  looking = false; firstGlance = false;
  status(fromBrowser ? t('Sharing stopped from the browser.', 'ブラウザ側で共有が停止されました。') : t('Sharing stopped. No screen was saved.', '共有を停止しました。画面は保存していません。'));
  renderName();
}

// what she caught for you (work) and the moments you shared (company) sit side by side: both are why she is here
const recapLabel = { catch: ['Catch', '気づき'], idea: ['Idea', 'アイデア'], cheer: ['Together', 'いっしょに'], question: ['Curious', '興味'] };
const recapIcon = { catch: '!', idea: '*', cheer: '+', question: '?' };
function recapText() {
  const minutes = $('recap').dataset.minutes;
  return [t(`Today with ${settings.name}: ${minutes} min together`, `${settings.name}と今日: いっしょに${minutes}分`), ...recapItems.map((item, i) => `${i + 1}. [${t(...recapLabel[item.type])}] ${item.text}`)].join('\n');
}
function showRecap(minutes) {
  const box = $('recap');
  box.dataset.minutes = minutes;
  $('recap-title').textContent = t(`Today with ${settings.name}`, `${settings.name}と今日`);
  const counts = Object.keys(recapLabel).map((k) => [k, recapItems.filter((i) => i.type === k).length]).filter(([, n]) => n)
    .map(([k, n]) => t({ catch: `${n} catch${n > 1 ? 'es' : ''}`, idea: `${n} idea${n > 1 ? 's' : ''}`, cheer: `${n} moment${n > 1 ? 's' : ''} together`, question: `${n} question${n > 1 ? 's' : ''}` }[k], `${recapLabel[k][1]}${n}件`));
  $('recap-counts').textContent = [t(`${minutes} min together`, `いっしょに${minutes}分`), ...counts].join(' · ');
  const list = $('recap-list');
  list.replaceChildren(...recapItems.slice(-6).map((item) => {
    const li = document.createElement('li');
    const tag = document.createElement('b'); tag.className = `rt rt-${item.type}`; tag.textContent = t(...recapLabel[item.type]); tag.title = recapIcon[item.type];
    li.append(tag, document.createTextNode(item.text));
    return li;
  }));
  if (recapItems.length > 6) { const more = document.createElement('li'); more.className = 'recap-more'; more.textContent = t(`+${recapItems.length - 6} more`, `ほか${recapItems.length - 6}件`); list.prepend(more); }
  if (!recapItems.length) { const none = document.createElement('li'); none.className = 'recap-more'; none.textContent = t('Quiet one: nothing needed a nudge.', '今日は静かな作業時間でした。'); list.append(none); }
  $('recap-copy').textContent = t('Copy', 'コピー');
  $('recap-close').textContent = t('Close', '閉じる');
  box.hidden = false;
}
$('recap-close').addEventListener('click', () => { $('recap').hidden = true; });
$('recap-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(recapText()); $('recap-copy').textContent = t('Copied', 'コピーしました'); }
  catch { status(t('Could not copy.', 'コピーできませんでした。')); }
});

/** Everything the sharing UI shows: pill, live preview box, mini-window offer, first-run guide. */
let guideClosed = false;
try { guideClosed = localStorage.getItem('mio-guide-done') === '1'; } catch { /* storage blocked: guide just shows each time */ }
const canMini = 'documentPictureInPicture' in window;
function renderShare() {
  const sharing = Boolean(screenStream);
  const label = sharePaused ? t('quiet mode', 'しずかモード') : t(`${settings.name} can see it`, `${settings.name}が見ています`);
  $('share-label').textContent = label;
  if (mini) mini.pill.querySelector('span').textContent = label;
  $('sharebox').hidden = !sharing;
  const box = $('sharebox');
  box.dataset.looking = String(looking);
  if (sharing) {
    $('share-kind').textContent = t(`${settings.name} sees this · ${surfaceName()}`, `${settings.name}にはこう見えています · ${surfaceName()}`);
    $('share-state').textContent = looking ? t('Looking…', '見ています…') : sharePaused ? t('Remarks paused. She still answers you.', 'コメントは停止中。話しかければ答えます。')
      : settings.talk === 'asked' ? t('She only speaks when you ask.', '話しかけたときだけ答えます。') : t('Watching quietly', '静かに見ています');
    $('share-pause').textContent = sharePaused ? t('Quiet mode is on · turn off', 'おやすみ中 · 解除する') : t('Quiet mode', 'しずかにしてもらう');
    $('share-pause').title = t('She stops speaking up on her own. She still answers when you talk to her.', '自分から話しかけるのをやめます。話しかければ答えます。');
    $('share-stop').textContent = t('Stop sharing', '共有を停止');
    $('share-focus').hidden = !settings.focus;
    $('share-focus').textContent = t(`Watching for: ${settings.focus}`, `注目: ${settings.focus}`);
    $('share-note').textContent = t('Live only. Nothing is recorded or stored.', 'ライブのみ。録画も保存もしません。');
    $('share-pause').hidden = settings.talk === 'asked';
    $('mini-offer').hidden = !canMini || Boolean(miniWindow);
    $('offer-text').textContent = t('She stays on top while you work.', '作業中も最前面にいてくれます。');
    $('offer-mini').textContent = t('Open mini window', '小窓を開く');
  }
  // first-run guide
  if (miniWindow) miniOpened = true;
  const done = { share: sharing || sharedBefore, mini: miniOpened, talk: userTurns > 0 };
  if (sharing) sharedBefore = true;
  const steps = [...$('guide').querySelectorAll('li')];
  $('g-share').textContent = t('Share a screen', '画面を共有する');
  $('g-mini').textContent = t('Open the mini window', '小窓を開く');
  $('g-talk').innerHTML = t('Hold <kbd>Space</kbd> and talk', '<kbd>Space</kbd>を押しながら話す');
  let current = null;
  for (const li of steps) {
    const key = li.dataset.step;
    li.hidden = key === 'mini' && !canMini;
    li.classList.toggle('done', done[key]);
    if (!li.hidden && !done[key] && !current) current = li;
    li.classList.remove('current');
  }
  current?.classList.add('current');
  $('share').classList.toggle('nudge', current?.dataset.step === 'share' && !$('guide').hidden);
  $('talk').classList.toggle('nudge', current?.dataset.step === 'talk' && !$('guide').hidden);
  const finished = !current;
  $('guide').hidden = guideClosed || !passcode;
  $('guide').classList.toggle('done', finished);
  if (finished && !guideClosed) setTimeout(() => closeGuide(), 2600);
}
let sharedBefore = false;
function closeGuide() {
  guideClosed = true;
  try { localStorage.setItem('mio-guide-done', '1'); } catch { /* ignore */ }
  renderShare();
}
$('guide-x').addEventListener('click', closeGuide);
$('share-stop').addEventListener('click', () => stopShare());
$('share-pause').addEventListener('click', () => { sharePaused = !sharePaused; renderShare(); });
$('offer-mini').addEventListener('click', () => void toggleMini().then(renderShare, () => status(t('Could not open the mini window.', '小窓を開けませんでした。'))));
setInterval(renderShare, 1000); // picks up passcode, first talk and a changed surface (tab/window switching)

const cooldown = () => ({ often: 12_000, sometimes: 35_000 })[settings.talk] ?? Infinity;

/** A passive look at the shared screen: she speaks only if something new and interesting appeared. */
async function glance(force = false) {
  if (!screenStream || busy || speaking || recording || !passcode || sharePaused) return;
  const current = signature();
  if (!current) return; // first frame not decoded yet: try again on the next tick
  const now = Date.now();
  const moving = changedTiles(current, previousSignature) >= 12;
  previousSignature = current;
  const differs = changedTiles(current, lastSentSignature) >= 14; // compared with what she last looked at, so a change during the cooldown is not forgotten
  if (differs) changeSeenAt ||= now; else changeSeenAt = 0;
  if (now - lastGlanceAt < 4000) return; // hard bound on API use
  const first = firstGlance; // the screen was just shared: she always acknowledges it
  if (first) { firstGlance = false; force = true; }
  if (!force) {
    if (!differs || settings.talk === 'asked' || now - lastRemarkAt < cooldown()) return;
    if (moving && now - changeSeenAt < 8000) return; // wait for a steady frame, but never more than 8 s: a video never settles
    if (now - lastGlanceAt < 10_000) return; // she looked recently and stayed quiet
  }
  lastSentSignature = current;
  lastGlanceAt = now; changeSeenAt = 0;
  busy = true;
  looking = true; renderShare();
  const turnAtStart = userTurns;
  if (avatarReady) lookAt(0.75, 0.25); // she visibly looks over at the screen
  try {
    const turn = await api('/api/turn', { kind: 'observe', first, user: settings.user, image: frameJpeg(), surface: screenStream?.getVideoTracks()[0]?.getSettings?.().displaySurface || '', focus: settings.focus || '', name: settings.name, tone: settings.tone, language: settings.language, last: lastRemark, remarks: remarks.slice(-4), history: history.slice(-6) });
    if (avatarReady) lookAt(0, 0);
    // the user started talking or typing meanwhile: their turn wins, drop this remark
    if (turn.decision === 'speak' && turn.text && screenStream && !recording && turnAtStart === userTurns && !sharePaused) {
      remarks.push(turn.text);
      sessionRemarks += 1; recapItems.push({ text: turn.text, type: ['catch', 'idea', 'cheer', 'question'].includes(turn.type) ? turn.type : 'idea' });
      remember(`${settings.name} noticed on the user's screen: ${turn.text}`);
      lastRemark = turn.text;
      lastRemarkAt = Date.now();
      busy = false; looking = false; renderShare();
      await say(turn.text, turn.emotion);
      // on a whole-screen share her own page is in view: what her speech changed is not news
      if (screenStream?.getVideoTracks()[0]?.getSettings?.().displaySurface === 'monitor') { lastSentSignature = signature(); previousSignature = lastSentSignature; }
    }
  } catch (error) {
    console.warn('glance failed', error);
  } finally {
    if (avatarReady && !speaking) lookAt(0, 0);
    busy = false; looking = false; renderShare();
  }
}
/** When it has been quiet for a while she checks in on the user, not on the screen: the part that makes her company.
 *  No screenshot is sent: it costs a high-detail image per call and tempts her to describe the screen; her recent remarks give enough context. */
async function care() {
  if (!screenStream || busy || speaking || recording || !passcode || sharePaused || settings.talk === 'asked') return;
  const gap = settings.talk === 'often' ? 40_000 : 150_000;
  const now = Date.now();
  if (now - lastActiveAt < gap || now - lastCareAt < gap) return;
  lastCareAt = now;
  busy = true;
  const turnAtStart = userTurns;
  try {
    const turn = await api('/api/turn', { kind: 'care', minutes: Math.round((now - shareStartedAt) / 60000), user: settings.user, name: settings.name, tone: settings.tone, language: settings.language, remarks: remarks.slice(-4) });
    if (turn.decision === 'speak' && turn.text && screenStream && !recording && turnAtStart === userTurns && !sharePaused) {
      remarks.push(turn.text);
      if (typeof recapItems !== 'undefined') recapItems.push({ type: 'cheer', text: turn.text });
      busy = false;
      await say(turn.text, turn.emotion || 'joy');
      lastActiveAt = Date.now(); // a check-in counts as company: the next one waits a full gap
    }
  } catch (error) {
    console.warn('care failed', error);
  } finally {
    busy = false;
  }
}

// A worker's timer keeps ticking at full rate when this tab is in the background (page timers are throttled there).
try {
  const ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1500)'], { type: 'text/javascript' })));
  ticker.onmessage = () => { void glance(); void care(); };
} catch {
  setInterval(() => { void glance(); void care(); }, 1500);
}

// ---------------------------------------------------------------- talking
let mic = null;
let wantTalk = false; // true while the button or Space is held
async function startTalking() {
  wantTalk = true;
  if (recording || !passcode) return;
  userTurns += 1;
  stopSpeaking();
  try {
    mic ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch {
    wantTalk = false;
    status(t('Microphone blocked: allow it in the address bar.', 'マイクがブロックされています。アドレスバーから許可してください。'));
    return;
  }
  // released while the permission prompt was open, or another press already started recording
  if (!wantTalk || recording) return;
  const chunks = [];
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
  recording = new MediaRecorder(mic, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
  watchLevel(recording);
  recording.ondataavailable = (event) => event.data.size && chunks.push(event.data);
  recording.onstop = () => void finishTalking(new Blob(chunks, { type: recording?.mimeType || 'audio/webm' }));
  recording.start();
  recording.startedAt = Date.now();
  $('talk').classList.add('on');
  presenter.setThinking?.(false);
  presenter.setListening?.(true); // her attentive "listening" motion while the user talks
  renderName();
}

/** Remember the loudest moment of a recording so silent clips are not sent for transcription. */
let meterContext = null;
function watchLevel(rec) {
  rec.peak = 0;
  try {
    meterContext ??= new AudioContext();
    const source = meterContext.createMediaStreamSource(mic);
    const analyser = meterContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      rec.peak = Math.max(rec.peak, Math.sqrt(sum / data.length));
    }, 40);
    rec.addEventListener('stop', () => { clearInterval(timer); source.disconnect(); }, { once: true });
  } catch { rec.peak = 1; } // no metering available: never block the clip
}

function stopTalking() {
  wantTalk = false;
  if (!recording || recording.state !== 'recording') return;
  recording.stop();
  presenter.setListening?.(false);
  $('talk').classList.remove('on');
}

async function finishTalking(blob) {
  const { startedAt = 0, peak = 1 } = recording || {};
  recording = null;
  renderName();
  if (Date.now() - startedAt < 450 || blob.size < 1200) return;
  // only trust the meter when it really measured something: a suspended meter reads 0 and must never block speech
  if (meterContext?.state === 'running' && peak > 0 && peak < 0.003) { status(t("I couldn't hear anything. Is the mic on?", '何も聞こえませんでした。マイクはオンですか？')); return; }
  playFiller();
  busy = true;
  presenter.setThinking?.(true);
  status(t(`${settings.name} is listening…`, `${settings.name}が聞いています…`));
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const audio = btoa(binary);
    try {
      await talkRequest(audio, blob.type);
    } catch (error) {
      if (error.talkStarted) throw error;
      // the combined endpoint is unavailable: fall back to the separate requests
      const { text } = await api('/api/transcribe', { audio, mime: blob.type, language: settings.language, name: settings.name });
      if (text) await chat(text);
    }
  } catch (error) {
    status(error.message === 'rate_limited' || error.message === 'bad_passcode' ? explain(error) : t(`Didn't catch that (${error.message})`, `聞き取れませんでした (${error.message})`));
  } finally {
    busy = false;
    presenter.setThinking?.(false);
  }
}

/** One request does transcription, the turn and the first sentence's voice; its lines arrive as each stage finishes. */
async function talkRequest(audio, mime) {
  const response = await fetch('/api/talk', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode },
    body: JSON.stringify({
      audio, mime, language: settings.language, name: settings.name, user: settings.user, tone: settings.tone, last: lastRemark,
      history: history.slice(-8), image: screenStream ? chatFrame() : '',
    }),
    signal: AbortSignal.timeout(32_000),
  });
  if (!response.ok || !response.body) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || `http_${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let started = false;
  let spoken = null;
  let first = null; // { part, promise }: the first sentence's voice, filled in when its line arrives
  let deliver = () => {};
  const handle = (message) => {
    if (message.error) throw Object.assign(new Error(message.error), { talkStarted: true });
    if ('user' in message) {
      started = true;
      if (message.user) remember(`The user said: ${message.user}`);
      if (!message.user) { status(t("Didn't catch that", '聞き取れませんでした')); return; }
      userTurns += 1;
      log('user', message.user);
      status(t(`${settings.name} is thinking…`, `${settings.name}が考えています…`));
    } else if (message.turn) {
      const turn = message.turn;
      first = { part: sentences(turn.text || '')[0], promise: new Promise((resolve) => { deliver = resolve; }) };
      presenter.setThinking?.(false);
      busy = false;
      status(t(`${settings.name} is here`, `${settings.name}がそばにいます`));
      if (screenStream) { lastSentSignature = signature(); lastRemarkAt = Date.now(); }
      // speak at once; say() awaits the first clip, which arrives on the next line
      spoken = say(turn.text || t('Hmm, say that again?', 'ん、もう一回言って？'), turn.emotion, first);
    } else if (message.audio && first) {
      deliver(message.part === first.part ? Uint8Array.from(atob(message.audio), (c) => c.charCodeAt(0)).buffer : null);
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let k = buffer.indexOf('\n'); k >= 0; k = buffer.indexOf('\n')) {
        const raw = buffer.slice(0, k);
        buffer = buffer.slice(k + 1);
        if (raw.trim()) handle(JSON.parse(raw));
      }
    }
  } catch (error) {
    error.talkStarted ||= started;
    throw error;
  } finally {
    deliver(null); // no audio line (voice failed or stream cut): say() requests the voice itself
  }
  if (spoken) await spoken;
}

/** A smaller screenshot than the glance uses: spoken answers are about the whole screen, not its fine print. */
function chatFrame() {
  const width = Math.min(1024, video.videoWidth || 1024);
  const canvas = sample(width, Math.round(width * (video.videoHeight || 576) / (video.videoWidth || 1024)));
  return canvas ? canvas.toDataURL('image/jpeg', 0.7) : '';
}

async function chat(message) {
  userTurns += 1;
  remember(`The user said: ${message}`);
  log('user', message);
  busy = true;
  presenter.setThinking?.(true);
  status(t(`${settings.name} is thinking…`, `${settings.name}が考えています…`));
  try {
    const turn = await api('/api/turn', {
      kind: 'chat', message, image: screenStream ? chatFrame() : '', history: history.slice(-9, -1),
      name: settings.name, user: settings.user, tone: settings.tone, language: settings.language, last: lastRemark,
    });
    presenter.setThinking?.(false);
    busy = false;
    status(t(`${settings.name} is here`, `${settings.name}がそばにいます`));
    if (screenStream) { lastSentSignature = signature(); lastRemarkAt = Date.now(); }
    await say(turn.text || t('Hmm, say that again?', 'ん、もう一回言って？'), turn.emotion);
  } catch (error) {
    status(explain(error));
  } finally {
    busy = false;
    presenter.setThinking?.(false);
  }
}

// ---------------------------------------------------------------- wiring
$('share').addEventListener('click', () => void toggleShare());
let feedHidden = false;
try { feedHidden = localStorage.getItem('mio-feed-hidden') === '1'; } catch { /* storage blocked */ }
let feedUnread = false;
/** The same comments switch on the main stage and in the mini window: one state, an unread dot while hidden. */
function renderFeedToggle() {
  const title = feedHidden ? t('Show comments', 'コメントを表示') : t('Hide comments', 'コメントを隠す');
  $('feed').hidden = feedHidden;
  for (const button of [$('feed-toggle'), mini?.feedToggle].filter(Boolean)) {
    button.title = title;
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-pressed', String(!feedHidden));
    button.classList.toggle('off', feedHidden);
  }
  if (mini?.feed) mini.feed.hidden = feedHidden;
}
function toggleFeed() {
  feedHidden = !feedHidden;
  feedUnread = false;
  try { localStorage.setItem('mio-feed-hidden', feedHidden ? '1' : '0'); } catch { /* storage blocked */ }
  renderFeedToggle();
}
$('feed-toggle').addEventListener('click', toggleFeed);
renderFeedToggle();
$('sample').addEventListener('click', () => void startSample());
const talk = $('talk');
talk.addEventListener('pointerdown', (event) => { event.preventDefault(); talk.setPointerCapture(event.pointerId); void startTalking(); });
talk.addEventListener('pointerup', stopTalking);
talk.addEventListener('pointercancel', stopTalking);
document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.repeat || event.target instanceof HTMLInputElement || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  void startTalking();
});
document.addEventListener('keyup', (event) => {
  if (event.code !== 'Space') return;
  // Space is the talk key: never let it also click whichever button has focus (it was toggling the comments switch)
  if (!(event.target instanceof HTMLInputElement) && !document.querySelector('dialog[open]')) event.preventDefault();
  stopTalking();
});
document.addEventListener('click', (event) => { const b = event.target.closest?.('button'); if (b && !b.closest('dialog')) b.blur(); });
window.addEventListener('blur', stopTalking);
$('chat').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('message').value.trim();
  if (!text || !passcode) return;
  $('message').value = '';
  stopSpeaking();
  void chat(text);
});

// ---------------------------------------------------------------- mini window (always on top)
let avatarCanvasCache = null;
function avatarCanvas() {
  if (avatarCanvasCache?.isConnected) return avatarCanvasCache;
  const search = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'CANVAS') return el;
      const inner = el.shadowRoot && search(el.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  avatarCanvasCache = (presenter.shadowRoot && search(presenter.shadowRoot)) || search(presenter);
  return avatarCanvasCache;
}

let miniOpening = false;
async function toggleMini() {
  if (miniWindow) { miniWindow.close(); return; }
  if (miniOpening) return; // a second click while the window is still being created
  if (!('documentPictureInPicture' in window)) {
    status(t('The mini window needs Chrome or Edge on a computer.', '小窓はPCのChromeかEdgeで使えます。'));
    return;
  }
  const canvas = avatarCanvas();
  if (!canvas) { status(t('She is still loading. Try again in a moment.', 'まだ読み込み中です。少し待ってからもう一度。')); return; }
  miniOpening = true;
  let win;
  try { win = await documentPictureInPicture.requestWindow({ width: 340, height: 430 }); }
  catch (error) { console.warn('mini window failed', error); status(t('Could not open the mini window.', '小窓を開けませんでした。')); return; }
  finally { miniOpening = false; }
  if (miniWindow) { win.close(); return; }
  miniWindow = win;
  window.__miniWindow = win; // for diagnostics
  const doc = win.document;
  doc.title = settings.name;
  const link = doc.createElement('link'); link.rel = 'stylesheet'; link.href = new URL('/style.css', location.href).href;
  doc.head.append(link);
  doc.body.className = 'mini';
  doc.body.innerHTML = `
    <video class="mini-video" autoplay muted playsinline></video>
    <div class="share-pill" hidden><i></i><span></span></div>
    <div class="mini-status"></div>
    <div class="caption"></div>
    <ol class="feed"></ol>
    <section class="mini-chat" hidden>
      <ol class="log"></ol>
      <div class="mini-last"></div>
      <form class="chat" autocomplete="off"><input maxlength="500" /><button type="submit" class="ghost">↑</button><button type="button" class="ghost mini-chat-close">×</button></form>
    </section>
    <div class="mini-state" aria-hidden="true"></div>
    <div class="mini-bar">
      <button type="button" class="talk"><span class="mic"></span><span class="mini-talk-label"></span></button>
      <button type="button" class="ghost mini-chat-toggle" aria-expanded="false">⌨</button>
      <button type="button" class="ghost feed-switch mini-feed-toggle">💬<i></i></button>
      <button type="button" class="ghost mini-share"></button>
    </div>`;
  const view = doc.querySelector('video');
  view.srcObject = canvas.captureStream(30);
  void view.play().catch(() => {});
  mini = {
    caption: doc.querySelector('.caption'), talk: doc.querySelector('.talk'), talkLabel: doc.querySelector('.mini-talk-label'),
    share: doc.querySelector('.mini-share'), pill: doc.querySelector('.share-pill'), status: doc.querySelector('.mini-status'),
    chat: doc.querySelector('.mini-chat'), log: doc.querySelector('.log'), input: doc.querySelector('.chat input'),
    toggle: doc.querySelector('.mini-chat-toggle'), send: doc.querySelector('.chat button'), last: doc.querySelector('.mini-last'), feed: doc.querySelector('.feed'), feedToggle: doc.querySelector('.mini-feed-toggle'),
  };
  mini.status.textContent = $('status').textContent;
  if ($('caption').classList.contains('on')) { mini.caption.textContent = $('caption').textContent; mini.caption.classList.add('on'); }
  for (const node of $('log').children) mini.log.append(doc.importNode(node, true));
  for (const node of [...$('feed').children].slice(-6)) { const copy = doc.importNode(node, true); copy.classList.add('old'); mini.feed.append(copy); }
  mini.feed.scrollTop = mini.feed.scrollHeight;
  mini.talk.addEventListener('pointerdown', (event) => { event.preventDefault(); mini.talk.setPointerCapture(event.pointerId); void startTalking(); });
  mini.talk.addEventListener('pointerup', stopTalking);
  mini.talk.addEventListener('pointercancel', stopTalking);
  mini.share.addEventListener('click', () => void toggleShare());
  mini.feedToggle.addEventListener('click', toggleFeed);
  renderFeedToggle();
  doc.querySelector('.mini-chat-close').setAttribute('aria-label', t('Back to voice', '声に戻る'));
  doc.querySelector('.mini-chat-close').addEventListener('click', () => mini.toggle.click());
  doc.querySelector('.mini-chat-toggle').addEventListener('click', () => {
    mini.chat.hidden = !mini.chat.hidden;
    doc.body.classList.toggle('chatting', !mini.chat.hidden);
    mini.toggle.setAttribute('aria-expanded', String(!mini.chat.hidden));
    if (!mini.chat.hidden) mini.input.focus();
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || mini.chat.hidden) return;
    mini.chat.hidden = true; doc.body.classList.remove('chatting'); mini.toggle.setAttribute('aria-expanded', 'false'); mini.toggle.focus();
  });
  doc.querySelector('.chat').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = mini.input.value.trim();
    if (!text || !passcode) return;
    mini.input.value = '';
    stopSpeaking();
    void chat(text);
  });
  const typing = (event) => event.target instanceof win.HTMLInputElement;
  doc.addEventListener('keydown', (event) => { if (event.code === 'Space' && !event.repeat && !typing(event)) { event.preventDefault(); void startTalking(); } });
  doc.addEventListener('keyup', (event) => { if (event.code === 'Space') { if (!typing(event)) event.preventDefault(); stopTalking(); } });
  win.addEventListener('blur', stopTalking);
  win.addEventListener('pagehide', () => {
    stopTalking();
    view.srcObject?.getTracks().forEach((track) => track.stop());
    miniWindow = null; mini = null; window.__rescheduleFrames(); renderName();
  });
  window.__rescheduleFrames();
  renderName();
}
$('mini-button').addEventListener('click', () => void toggleMini());

function renderState() {
  const state = recording ? 'listening' : speaking ? 'speaking' : busy ? 'thinking' : '';
  if (recording || speaking) lastActiveAt = Date.now();
  if (stage.dataset.state !== state) stage.dataset.state = state;
  const body = miniWindow && !miniWindow.closed ? miniWindow.document.body : null;
  if (body && body.dataset.state !== state) body.dataset.state = state;
}
try {
  const stateTicker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 150)'], { type: 'text/javascript' })));
  stateTicker.onmessage = renderState;
} catch {
  setInterval(renderState, 150);
}

$('forget').addEventListener('click', () => {
  memory = null; sessionNotes.length = 0; savedThisVisit = false;
  try { localStorage.removeItem('mio-memory'); } catch { /* nothing stored */ }
  status(t('Done. She has forgotten your past chats.', '忘れました。過去の会話メモを消しました。'));
});

const settingsDialog = $('settings');
$('settings-button').addEventListener('click', () => {
  const form = settingsDialog.querySelector('form');
  for (const [key, value] of Object.entries(settings)) if (form.elements[key]) form.elements[key].value = value;
  form.elements.focus.placeholder = t("typos and numbers that don't add up", '誤字や、数字の食い違いなど');
  settingsDialog.returnValue = ''; // otherwise Escape would re-apply the previous 'save'
  settingsDialog.showModal();
  $('settings-button').setAttribute('aria-expanded', 'true');
});
settingsDialog.addEventListener('close', () => {
  $('settings-button').setAttribute('aria-expanded', 'false');
  if (settingsDialog.returnValue !== 'save') return;
  const form = settingsDialog.querySelector('form');
  settings = {
    name: form.elements.name.value.trim().slice(0, 24) || defaults.name,
    user: form.elements.user.value.trim().slice(0, 24),
    focus: form.elements.focus.value.trim().slice(0, 120),
    tone: form.elements.tone.value, language: form.elements.language.value, talk: form.elements.talk.value,
  };
  localStorage.setItem('mio-settings', JSON.stringify(settings));
  fillers = [];
  void prepareFillers();
  renderName();
  if (mini) mini.status.textContent = $('status').textContent;
});

async function checkPasscode(code) {
  const response = await fetch('/api/status', { headers: { 'x-demo-passcode': code }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return response.json();
}

async function unlockAudio() {
  if (audioUnlocked) return;
  if (typeof presenter.resumeAudioPlayback !== 'function') return; // SDK not loaded yet: retried when she is ready
  try { await presenter.resumeAudioPlayback(); audioUnlocked = true; } catch { /* retried on the next gesture */ }
}

const gate = $('gate');
gate.addEventListener('cancel', (event) => event.preventDefault()); // Escape must not leave a dead page
let gateBusy = false;
$('gate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (gateBusy) return;
  const field = event.target.elements.passcode;
  const code = field.value.trim();
  if (!code) return;
  gateBusy = true;
  const startButton = event.target.querySelector('menu button');
  startButton.disabled = true;
  void unlockAudio();
  speechSynthesis.speak(new SpeechSynthesisUtterance('')); // unlock the fallback voice inside the gesture
  let result;
  try { result = await checkPasscode(code); } catch { result = null; } finally { gateBusy = false; startButton.disabled = false; }
  if (!result?.passcodeOk) {
    $('gate-error').hidden = false;
    $('gate-error').textContent = result
      ? t('That passcode did not work. Please try again.', '合言葉が違います。もう一度お試しください。')
      : t('Could not reach the server. Check your connection and try again.', 'サーバーに接続できません。接続を確認してもう一度お試しください。');
    field.select();
    return;
  }
  $('gate-error').hidden = true;
  passcode = code;
  localStorage.setItem('mio-passcode', code);
  ttsReady = result.tts;
  voiceKind = result.voice || voiceKind; renderFooter();
  gate.close();
  void greet();
});

let greeted = false;
async function greet() {
  if (greeted) return;
  greeted = true;
  for (let i = 0; !avatarSettled && i < 150; i++) await sleep(200); // never wait forever on a stuck SDK download
  status(t(`${settings.name} is here`, `${settings.name}がそばにいます`));
  const hello = settings.user ? t(`Hi ${settings.user}, I'm ${settings.name}!`, `やっほー${settings.user}、${settings.name}だよ！`) : t(`Hi, I'm ${settings.name}!`, `やっほー、${settings.name}だよ！`);
  let line = `${hello} ${t("Share a screen and I'll keep you company.", '画面を共有してくれたら、一緒に見てるね。')}`;
  if (memory?.notes?.length) {
    // she remembers the last visit: a short personal welcome, with the plain greeting as the fallback
    try {
      const turn = await Promise.race([
        api('/api/turn', { kind: 'greet', memory: memory.notes.join('\n'), user: settings.user, name: settings.name, tone: settings.tone, language: settings.language }),
        sleep(4500).then(() => null),
      ]);
      if (turn?.decision === 'speak' && turn.text && !/lost my train|聞き逃し/.test(turn.text)) line = turn.text;
    } catch { /* keep the plain greeting */ }
  }
  await say(line, 'joy');
  void prepareFillers();
}

document.addEventListener('pointerdown', () => void unlockAudio(), { once: false });

async function start() {
  renderName();
  fetch('/api/status').then((r) => r.json()).then((s) => { voiceKind = s.voice || ''; renderFooter(); }).catch(() => {});
  const avatar = loadAvatar()
    .catch((error) => { console.warn('avatar failed', error); status(t('Her 3D view did not load. She can still talk; reload to retry.', '3D表示を読み込めませんでした。会話はできます。再読み込みで再試行。')); stage.dataset.booting = 'false'; })
    .finally(() => { avatarSettled = true; });
  // a link may carry the passcode (?code=…) so a visitor only has to click once; keep it out of the address bar
  const linked = new URLSearchParams(location.search).get('code');
  if (linked) {
    passcode = linked.trim().slice(0, 64);
    try { window.history.replaceState(null, '', location.pathname); } catch { /* cosmetic only */ } // (`history` here is the chat log)
  }
  let known = {};
  if (passcode) try { known = await checkPasscode(passcode); } catch { /* offline: ask again below */ }
  if (linked && known.passcodeOk) { try { localStorage.setItem('mio-passcode', passcode); } catch { /* storage blocked */ } }
  if (passcode && known.passcodeOk === false) localStorage.removeItem('mio-passcode'); // the server no longer accepts it
  if (known.passcodeOk) {
    ttsReady = known.tts;
    voiceKind = known.voice || voiceKind; renderFooter();
    // audio needs one gesture: the first click or key press anywhere unlocks it and she greets
    status(t('Click anywhere to say hi', 'どこかをクリックすると挨拶します'));
    $('wake').textContent = t(`▶  Say hi to ${settings.name}`, `▶  ${settings.name}に挨拶する`);
    $('wake').hidden = false;
    const wake = () => { $('wake').hidden = true; document.removeEventListener('pointerdown', wake); document.removeEventListener('keydown', wake); void unlockAudio(); void greet(); };
    document.addEventListener('pointerdown', wake);
    document.addEventListener('keydown', wake);
    $('wake').addEventListener('click', wake);
  } else {
    passcode = '';
    gate.showModal();
  }
  await avatar;
  if (!passcode) status(t('Waiting for passcode', '合言葉の入力待ち'));
}

void start();
