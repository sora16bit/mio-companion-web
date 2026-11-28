// Speech to text, shared by /api/transcribe and /api/talk.
import { openaiKey } from './_lib.js';

const MODEL = process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe';

/** Transcribe a base64 audio clip. Throws {status} errors; returns trimmed text ('' when nothing was said). */
export async function transcribe({ audio = '', mime = 'audio/webm', language = 'en', name = 'Mio' }) {
  const bytes = Buffer.from(String(audio), 'base64');
  if (!bytes.length || bytes.length > 3_000_000) throw Object.assign(new Error('bad_audio'), { status: 400 });
  const ja = language === 'ja';
  const form = new FormData();
  form.append('model', MODEL);
  form.append('language', ja ? 'ja' : 'en');
  // a hint, not an instruction: helps the name and the register come out right
  const who = String(name).replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 24) || 'Mio';
  form.append('prompt', ja
    ? `${who}、というAIコンパニオンに話しかけている短い日常会話。呼びかけの名前は「${who}」。`
    : `A short casual conversation with an AI companion named ${who}. The speaker may say "${who}" or "hey ${who}". They talk about what is on their screen.`);
  form.append('file', new Blob([bytes], { type: mime }), mime.includes('wav') ? 'speech.wav' : mime.includes('mp4') ? 'speech.m4a' : mime.includes('mpeg') ? 'speech.mp3' : 'speech.webm');
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${openaiKey()}` },
    body: form,
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(`openai_${response.status}`), { status: 502 });
  return String(payload.text || '').trim();
}
