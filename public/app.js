// Mio: a screen-side AI companion. Perxona Presenter (Direct mode) renders her own VRM with her own motions;
// ElevenLabs gives her a voice; OpenAI looks at the screen the user chose to share.
const SDK = 'https://cdn.perxona.ai/asia/prod/connect/latest/widget/entry/presenter.js';
const $ = (id) => document.getElementById(id);
const presenter = $('presenter');
const stage = $('stage');
const video = $('screen');

const defaults = { name: 'Mio', tone: 'cheerful', language: 'en', talk: 'often' };
let settings = { ...defaults, ...JSON.parse(localStorage.getItem('mio-settings') || '{}') };
let passcode = localStorage.getItem('mio-passcode') || '';
let ttsReady = false;
let avatarReady = false;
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

const t = (en, ja) => (settings.language === 'ja' ? ja : en);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function status(text) { $('status').textContent = text; }
function renderName() {
  $('name-label').textContent = settings.name;
  $('message').placeholder = t(`Or type to ${settings.name}…`, `${settings.name}に文字で話しかける…`);
  $('talk-label').textContent = recording ? t('Listening… release to send', '聞いてるよ…離すと送信') : t('Hold to talk', '長押しで話す');
  $('share').textContent = screenStream ? t('Stop sharing', '共有を停止') : t('Share a screen', '画面を共有');
  document.title = `${settings.name} — an AI companion who looks at your screen with you`;
}

function log(role, text) {
  history.push({ role, text });
  const item = document.createElement('li');
  item.className = role;
  const who = document.createElement('b');
  who.textContent = role === 'user' ? t('You', 'あなた') : settings.name;
  item.append(who, document.createTextNode(text));
  $('log').prepend(item);
}

let captionTimer = 0;
function caption(text) {
  const el = $('caption');
  el.textContent = text;
  el.classList.toggle('on', Boolean(text));
  clearTimeout(captionTimer);
  if (text) captionTimer = setTimeout(() => el.classList.remove('on'), Math.max(4000, text.length * 90));
}

async function api(path, body, binary = false) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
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
  presenter.setCameraOrbit?.({ target: { point: [x, y - 0.03, z] }, distance: 1.05, yaw: 0, pitch: 2, fov: 30 });
  presenter.setExpressionWeight?.('relaxed', 0.2);
  await sleep(1200); // let the SDK's own loading ring fade before revealing her
  avatarReady = true;
  stage.dataset.booting = 'false';
}

async function backdrop() {
  const canvas = document.createElement('canvas');
  canvas.width = 1280; canvas.height = 720;
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  g.fillStyle = '#0d1222'; g.fillRect(0, 0, w, h);
  const sky = g.createRadialGradient(w / 2, h * 0.95, 0, w / 2, h * 0.95, w * 0.62);
  sky.addColorStop(0, '#2a3354'); sky.addColorStop(0.5, '#141c33'); sky.addColorStop(1, '#0d1222');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  const glow = g.createRadialGradient(w / 2, h * 0.7, 0, w / 2, h * 0.7, w * 0.4);
  glow.addColorStop(0, '#2477724f'); glow.addColorStop(1, '#24777200');
  g.fillStyle = glow; g.fillRect(0, 0, w, h);
  g.fillStyle = '#a8b8e540';
  for (let yy = 20; yy < h; yy += 40) for (let xx = 20; xx < w; xx += 40) {
    const edge = Math.hypot((xx - w / 2) / (w * 0.45), (yy - h / 2) / (h * 0.45));
    if (edge > 0.6) { g.globalAlpha = Math.min(1, (edge - 0.6) * 2); g.beginPath(); g.arc(xx, yy, 1.4, 0, Math.PI * 2); g.fill(); }
  }
  g.globalAlpha = 1;
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function expression(emotion) {
  const target = { joy: 'happy', concerned: 'sad', surprised: 'surprised' }[emotion] || 'relaxed';
  for (const name of ['happy', 'sad', 'surprised', 'relaxed']) presenter.setExpressionWeight?.(name, name === target ? (target === 'relaxed' ? 0.25 : 0.45) : 0);
  setTimeout(() => {
    for (const name of ['happy', 'sad', 'surprised']) presenter.setExpressionWeight?.(name, 0);
    presenter.setExpressionWeight?.('relaxed', 0.2);
  }, 4200);
}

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
  speaking = false;
}

async function say(text, emotion = 'neutral') {
  if (!text) return;
  if (fillerPlaying) { await fillerPlaying; fillerPlaying = null; } else stopSpeaking();
  const generation = speechGeneration;
  speaking = true;
  log('mio', text);
  caption(text);
  if (avatarReady) expression(emotion);
  try {
    if (ttsReady && avatarReady) {
      const parts = sentences(text);
      let next = api('/api/tts', { text: parts[0], tone: settings.tone }, true);
      for (let i = 0; i < parts.length; i++) {
        const audio = await next;
        if (generation !== speechGeneration) return;
        if (i + 1 < parts.length) next = api('/api/tts', { text: parts[i + 1], tone: settings.tone }, true);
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
function sample(width, height) {
  if (!video.videoWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').drawImage(video, 0, 0, width, height);
  return canvas;
}

function signature() {
  const canvas = sample(32, 18);
  if (!canvas) return null;
  const data = canvas.getContext('2d').getImageData(0, 0, 32, 18).data;
  const out = new Uint8Array(32 * 18);
  for (let i = 0; i < out.length; i++) out[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
  return out;
}

const changedTiles = (a, b) => (a && b ? a.reduce((n, v, i) => n + (Math.abs(v - b[i]) > 22 ? 1 : 0), 0) : 576);

function frameJpeg() {
  const scale = Math.min(1, 1280 / (video.videoWidth || 1280));
  const canvas = sample(Math.round(video.videoWidth * scale), Math.round(video.videoHeight * scale));
  return canvas ? canvas.toDataURL('image/jpeg', 0.78) : '';
}

async function toggleShare() {
  if (screenStream) return stopShare();
  if (!navigator.mediaDevices?.getDisplayMedia) {
    status(t('Screen sharing needs a desktop browser (Chrome or Edge). You can still talk to her.', '画面共有はPCのChromeかEdgeで使えます。会話はこのままできます。'));
    return;
  }
  try {
    screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
  } catch { return; }
  video.srcObject = screenStream;
  await video.play().catch(() => {});
  screenStream.getVideoTracks()[0].addEventListener('ended', stopShare);
  $('share-pill').hidden = false;
  $('share-label').textContent = t(`${settings.name} can see it`, `${settings.name}が見ています`);
  lastSentSignature = null; previousSignature = null;
  lastRemarkAt = 0;
  renderName();
  firstGlance = true; // she comments on the newly shared screen as soon as she is free
}

function stopShare() {
  screenStream?.getTracks().forEach((track) => track.stop());
  screenStream = null;
  video.srcObject = null;
  $('share-pill').hidden = true;
  renderName();
}

const cooldown = () => ({ often: 12_000, sometimes: 35_000 })[settings.talk] ?? Infinity;

/** A passive look at the shared screen: she speaks only if something new and interesting appeared. */
async function glance(force = false) {
  if (!screenStream || busy || speaking || recording || !passcode) return;
  if (firstGlance) { firstGlance = false; force = true; }
  const current = signature();
  if (!current) return;
  const steady = changedTiles(current, previousSignature) < 12;
  previousSignature = current;
  if (!force && (!steady || changedTiles(current, lastSentSignature) < 14 || Date.now() - lastRemarkAt < cooldown())) return;
  lastSentSignature = current;
  busy = true;
  try {
    const turn = await api('/api/turn', { kind: 'observe', image: frameJpeg(), name: settings.name, tone: settings.tone, language: settings.language, last: lastRemark, history: history.slice(-6) });
    if (turn.decision === 'speak' && turn.text && screenStream && !recording) {
      lastRemark = turn.text;
      lastRemarkAt = Date.now();
      busy = false;
      await say(turn.text, turn.emotion);
    }
  } catch (error) {
    status(t(`Couldn't look: ${error.message}`, `画面を見られませんでした: ${error.message}`));
  } finally {
    busy = false;
  }
}
setInterval(() => void glance(), 1500);

// ---------------------------------------------------------------- talking
let mic = null;
async function startTalking() {
  if (recording || !passcode) return;
  stopSpeaking();
  try {
    mic ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    status(t('Microphone blocked: allow it in the address bar.', 'マイクがブロックされています。アドレスバーから許可してください。'));
    return;
  }
  const chunks = [];
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
  recording = new MediaRecorder(mic, type ? { mimeType: type } : {});
  recording.ondataavailable = (event) => event.data.size && chunks.push(event.data);
  recording.onstop = () => void finishTalking(new Blob(chunks, { type: recording?.mimeType || 'audio/webm' }));
  recording.start();
  recording.startedAt = Date.now();
  $('talk').classList.add('on');
  presenter.setThinking?.(false);
  renderName();
}

function stopTalking() {
  if (!recording || recording.state !== 'recording') return;
  recording.stop();
  $('talk').classList.remove('on');
}

async function finishTalking(blob) {
  const short = Date.now() - (recording?.startedAt || 0) < 350;
  recording = null;
  renderName();
  if (short || blob.size < 1200) return;
  playFiller();
  busy = true;
  presenter.setThinking?.(true);
  status(t('Listening…', '聞き取り中…'));
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const audio = btoa(binary);
    const { text } = await api('/api/transcribe', { audio, mime: blob.type, language: settings.language });
    if (text) await chat(text);
  } catch (error) {
    status(t(`Didn't catch that (${error.message})`, `聞き取れませんでした (${error.message})`));
  } finally {
    busy = false;
    presenter.setThinking?.(false);
  }
}

async function chat(message) {
  log('user', message);
  busy = true;
  presenter.setThinking?.(true);
  status(t('Thinking…', '考え中…'));
  try {
    const turn = await api('/api/turn', {
      kind: 'chat', message, image: screenStream ? frameJpeg() : '', history: history.slice(-9, -1),
      name: settings.name, tone: settings.tone, language: settings.language, last: lastRemark,
    });
    presenter.setThinking?.(false);
    busy = false;
    status(t('Ready', '準備OK'));
    if (screenStream) { lastSentSignature = signature(); lastRemarkAt = Date.now(); }
    await say(turn.text || t('Hmm, say that again?', 'ん、もう一回言って？'), turn.emotion);
  } catch (error) {
    status(t(`Something went wrong (${error.message})`, `うまくいきませんでした (${error.message})`));
  } finally {
    busy = false;
    presenter.setThinking?.(false);
  }
}

// ---------------------------------------------------------------- wiring
$('share').addEventListener('click', () => void toggleShare());
const talk = $('talk');
talk.addEventListener('pointerdown', (event) => { event.preventDefault(); talk.setPointerCapture(event.pointerId); void startTalking(); });
talk.addEventListener('pointerup', stopTalking);
talk.addEventListener('pointercancel', stopTalking);
document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.repeat || event.target instanceof HTMLInputElement || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  void startTalking();
});
document.addEventListener('keyup', (event) => { if (event.code === 'Space') stopTalking(); });
window.addEventListener('blur', stopTalking);
$('chat').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('message').value.trim();
  if (!text || !passcode) return;
  $('message').value = '';
  stopSpeaking();
  void chat(text);
});

const settingsDialog = $('settings');
$('settings-button').addEventListener('click', () => {
  const form = settingsDialog.querySelector('form');
  for (const [key, value] of Object.entries(settings)) if (form.elements[key]) form.elements[key].value = value;
  settingsDialog.showModal();
});
settingsDialog.addEventListener('close', () => {
  if (settingsDialog.returnValue !== 'save') return;
  const form = settingsDialog.querySelector('form');
  settings = {
    name: form.elements.name.value.trim().slice(0, 24) || defaults.name,
    tone: form.elements.tone.value, language: form.elements.language.value, talk: form.elements.talk.value,
  };
  localStorage.setItem('mio-settings', JSON.stringify(settings));
  fillers = [];
  void prepareFillers();
  renderName();
});

async function checkPasscode(code) {
  const response = await fetch('/api/status', { headers: { 'x-demo-passcode': code } });
  return response.json();
}

async function unlockAudio() {
  if (audioUnlocked) return;
  try { await presenter.resumeAudioPlayback?.(); audioUnlocked = true; } catch { /* retried on the next gesture */ }
}

const gate = $('gate');
$('gate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = event.target.elements.passcode.value.trim();
  void unlockAudio();
  speechSynthesis.speak(new SpeechSynthesisUtterance('')); // unlock the fallback voice inside the gesture
  const result = await checkPasscode(code).catch(() => ({}));
  if (!result.passcodeOk) {
    $('gate-error').hidden = false;
    $('gate-error').textContent = 'That passcode did not work.';
    return;
  }
  passcode = code;
  localStorage.setItem('mio-passcode', code);
  ttsReady = result.tts;
  gate.close();
  void greet();
});

let greeted = false;
async function greet() {
  if (greeted) return;
  greeted = true;
  while (!avatarReady) await sleep(200);
  status(t('Ready', '準備OK'));
  await say(t(`Hi, I'm ${settings.name}! Share a screen and I'll keep you company.`, `やっほー、${settings.name}だよ！画面を共有してくれたら、一緒に見てるね。`), 'joy');
  void prepareFillers();
}

document.addEventListener('pointerdown', () => void unlockAudio(), { once: false });

async function start() {
  renderName();
  const avatar = loadAvatar().catch((error) => { status(`Avatar unavailable: ${error.message}`); stage.dataset.booting = 'false'; });
  const known = passcode ? await checkPasscode(passcode).catch(() => ({})) : {};
  if (known.passcodeOk) {
    ttsReady = known.tts;
    // audio needs one gesture: the first click anywhere unlocks it and she greets
    status(t('Click anywhere to say hi', 'どこかをクリックすると挨拶します'));
    document.addEventListener('pointerdown', () => void greet(), { once: true });
  } else {
    passcode = '';
    gate.showModal();
  }
  await avatar;
  if (!passcode) status(t('Waiting for passcode', '合言葉の入力待ち'));
}

void start();
