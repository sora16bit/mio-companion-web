// Mio: a screen-side AI companion. Perxona Presenter (Direct mode) renders her own VRM with her own motions;
// ElevenLabs gives her a voice; OpenAI looks at the screen the user chose to share.
const SDK = 'https://cdn.perxona.ai/asia/prod/connect/latest/widget/entry/presenter.js';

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

const defaults = { name: 'Mio', tone: 'cheerful', language: 'en', talk: 'often' };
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
  $('mini-button').textContent = miniWindow ? t('Close mini window', '小窓を閉じる') : t('Mini window ↗', '小窓で表示 ↗');
  if (mini) {
    mini.talkLabel.textContent = $('talk-label').textContent;
    mini.share.textContent = $('share').textContent;
    mini.pill.hidden = !screenStream;
    mini.talk.classList.toggle('on', Boolean(recording));
  }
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
  if (mini) mini.log.prepend(mini.log.ownerDocument.importNode(item, true));
}

let captionTimer = 0;
function caption(text) {
  const el = $('caption');
  const targets = [el, mini?.caption].filter(Boolean);
  for (const target of targets) { target.textContent = text; target.classList.toggle('on', Boolean(text)); }
  clearTimeout(captionTimer);
  if (text) captionTimer = setTimeout(() => { for (const target of [el, mini?.caption].filter(Boolean)) target.classList.remove('on'); }, Math.max(4000, text.length * 90));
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
  audioUnlocked = false;
  void unlockAudio(); // the passcode click may have come before the SDK existed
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

/** Where she looks: (0, 0) is at the user; x > 0 is toward the shared screen beside her. */
function lookAt(x, y) {
  presenter.setExpressionWeight?.('attentionLeft', Math.max(0, -x));
  presenter.setExpressionWeight?.('attentionRight', Math.max(0, x));
  presenter.setExpressionWeight?.('attentionUp', Math.max(0, -y));
  presenter.setExpressionWeight?.('attentionDown', Math.max(0, y));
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
    next = Promise.resolve(preloaded).then((audio) => audio || api('/api/tts', { text: parts[0], tone: settings.tone }, true));
    next.catch(() => {});
  }
  if (fillerPlaying) await Promise.race([fillerPlaying, sleep(200)]); // let a nearly finished "Hmm," end, but never wait long
  stopSpeaking();
  const generation = speechGeneration;
  speaking = true;
  log('mio', text);
  caption(text);
  if (avatarReady) { expression(emotion); lookAt(0, 0); }
  try {
    if (voiced) {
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
  if (!miniWindow && 'documentPictureInPicture' in window) status(t('Tip: open the mini window to keep her on top while you work.', 'ヒント：小窓で表示すると、作業中も最前面にいます。'));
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
  const turnAtStart = userTurns;
  if (avatarReady) lookAt(0.75, 0.25); // she visibly looks over at the screen
  try {
    const turn = await api('/api/turn', { kind: 'observe', image: frameJpeg(), name: settings.name, tone: settings.tone, language: settings.language, last: lastRemark, remarks: remarks.slice(-4), history: history.slice(-6) });
    if (avatarReady) lookAt(0, 0);
    // the user started talking or typing meanwhile: their turn wins, drop this remark
    if (turn.decision === 'speak' && turn.text && screenStream && !recording && turnAtStart === userTurns) {
      remarks.push(turn.text);
      lastRemark = turn.text;
      lastRemarkAt = Date.now();
      busy = false;
      await say(turn.text, turn.emotion);
    }
  } catch (error) {
    console.warn('glance failed', error);
  } finally {
    if (avatarReady && !speaking) lookAt(0, 0);
    busy = false;
  }
}
// A worker's timer keeps ticking at full rate when this tab is in the background (page timers are throttled there).
try {
  const ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1500)'], { type: 'text/javascript' })));
  ticker.onmessage = () => void glance();
} catch {
  setInterval(() => void glance(), 1500);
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
  $('talk').classList.remove('on');
}

async function finishTalking(blob) {
  const { startedAt = 0, peak = 1 } = recording || {};
  recording = null;
  renderName();
  if (Date.now() - startedAt < 450 || blob.size < 1200) return;
  if (peak < 0.008) { status(t("I couldn't hear anything. Is the mic on?", '何も聞こえませんでした。マイクはオンですか？')); return; }
  playFiller();
  busy = true;
  presenter.setThinking?.(true);
  status(t('Listening…', '聞き取り中…'));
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
    status(t(`Didn't catch that (${error.message})`, `聞き取れませんでした (${error.message})`));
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
      audio, mime, language: settings.language, name: settings.name, tone: settings.tone, last: lastRemark,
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
      if (!message.user) { status(t("Didn't catch that", '聞き取れませんでした')); return; }
      userTurns += 1;
      log('user', message.user);
      status(t('Thinking…', '考え中…'));
    } else if (message.turn) {
      const turn = message.turn;
      first = { part: sentences(turn.text || '')[0], promise: new Promise((resolve) => { deliver = resolve; }) };
      presenter.setThinking?.(false);
      busy = false;
      status(t('Ready', '準備OK'));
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
  log('user', message);
  busy = true;
  presenter.setThinking?.(true);
  status(t('Thinking…', '考え中…'));
  try {
    const turn = await api('/api/turn', {
      kind: 'chat', message, image: screenStream ? chatFrame() : '', history: history.slice(-9, -1),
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

// ---------------------------------------------------------------- mini window (always on top)
function avatarCanvas() {
  const search = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'CANVAS') return el;
      const inner = el.shadowRoot && search(el.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return (presenter.shadowRoot && search(presenter.shadowRoot)) || search(presenter);
}

async function toggleMini() {
  if (miniWindow) { miniWindow.close(); return; }
  if (!('documentPictureInPicture' in window)) {
    status(t('The mini window needs Chrome or Edge on a computer.', '小窓はPCのChromeかEdgeで使えます。'));
    return;
  }
  const canvas = avatarCanvas();
  if (!canvas) { status(t('She is still loading. Try again in a moment.', 'まだ読み込み中です。少し待ってからもう一度。')); return; }
  const win = await documentPictureInPicture.requestWindow({ width: 340, height: 430 });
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
    <section class="mini-chat" hidden>
      <ol class="log"></ol>
      <form class="chat" autocomplete="off"><input maxlength="500" /><button type="submit" class="ghost">↑</button></form>
    </section>
    <div class="mini-bar">
      <button type="button" class="talk"><span class="mic"></span><span class="mini-talk-label"></span></button>
      <button type="button" class="ghost mini-chat-toggle" title="Type to her / see the conversation">💬</button>
      <button type="button" class="ghost mini-share"></button>
    </div>`;
  const view = doc.querySelector('video');
  view.srcObject = canvas.captureStream(30);
  void view.play().catch(() => {});
  mini = {
    caption: doc.querySelector('.caption'), talk: doc.querySelector('.talk'), talkLabel: doc.querySelector('.mini-talk-label'),
    share: doc.querySelector('.mini-share'), pill: doc.querySelector('.share-pill'), status: doc.querySelector('.mini-status'),
    chat: doc.querySelector('.mini-chat'), log: doc.querySelector('.log'), input: doc.querySelector('.chat input'),
  };
  for (const node of $('log').children) mini.log.append(doc.importNode(node, true));
  mini.input.placeholder = $('message').placeholder;
  mini.pill.querySelector('span').textContent = t(`${settings.name} can see it`, `${settings.name}が見ています`);
  mini.talk.addEventListener('pointerdown', (event) => { event.preventDefault(); mini.talk.setPointerCapture(event.pointerId); void startTalking(); });
  mini.talk.addEventListener('pointerup', stopTalking);
  mini.talk.addEventListener('pointercancel', stopTalking);
  mini.share.addEventListener('click', () => void toggleShare());
  doc.querySelector('.mini-chat-toggle').addEventListener('click', () => {
    mini.chat.hidden = !mini.chat.hidden;
    doc.body.classList.toggle('chatting', !mini.chat.hidden);
    if (!mini.chat.hidden) mini.input.focus();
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
  doc.addEventListener('keyup', (event) => { if (event.code === 'Space' && !typing(event)) stopTalking(); });
  win.addEventListener('blur', stopTalking);
  win.addEventListener('pagehide', () => { miniWindow = null; mini = null; window.__rescheduleFrames(); renderName(); });
  window.__rescheduleFrames();
  renderName();
}
$('mini-button').addEventListener('click', () => void toggleMini());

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
  if (typeof presenter.resumeAudioPlayback !== 'function') return; // SDK not loaded yet: retried when she is ready
  try { await presenter.resumeAudioPlayback(); audioUnlocked = true; } catch { /* retried on the next gesture */ }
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
  while (!avatarSettled) await sleep(200);
  status(t('Ready', '準備OK'));
  await say(t(`Hi, I'm ${settings.name}! Share a screen and I'll keep you company.`, `やっほー、${settings.name}だよ！画面を共有してくれたら、一緒に見てるね。`), 'joy');
  void prepareFillers();
}

document.addEventListener('pointerdown', () => void unlockAudio(), { once: false });

async function start() {
  renderName();
  const avatar = loadAvatar()
    .catch((error) => { console.warn('avatar failed', error); status(t('Her 3D view did not load. She can still talk; reload to retry.', '3D表示を読み込めませんでした。会話はできます。再読み込みで再試行。')); stage.dataset.booting = 'false'; })
    .finally(() => { avatarSettled = true; });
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
