// Mio's voice as MP3 for the avatar to lip-sync: ElevenLabs when configured, otherwise OpenAI text-to-speech.
import { openaiKey } from './_lib.js';

const styles = {
  cheerful: 'Speak like a cheerful, friendly young woman chatting with a close friend: bright, warm, natural pace.',
  gentle: 'Speak softly and warmly, calm and kind, unhurried.',
  cool: 'Speak calmly and evenly, relaxed and understated, a little dry.',
  polite: 'Speak politely and clearly, warm and attentive.',
};

// What the line should sound like, for the OpenAI voice (which takes free-text instructions).
const feelings = {
  neutral: '',
  joy: 'This line is happy: sound genuinely delighted, brighter and livelier, a smile in the voice, a touch faster.',
  curious: 'This line is curious: lightly lifted, interested, with a slightly rising, inquisitive intonation.',
  concerned: 'This line is worried and caring: softer and slower, lower energy, gentle and reassuring, never dramatic.',
  surprised: 'This line is surprised: animated and expressive, a quick intake of wonder, more pitch movement, a bit faster.',
};

// ElevenLabs voice_settings per emotion. eleven_flash_v2_5 audibly honours `speed` (0.7-1.2) and `stability`
// (lower = more varied, but very low is erratic); style/similarity_boost/use_speaker_boost are accepted but subtle.
const voices = {
  neutral: { stability: 0.45, similarity_boost: 0.8, style: 0.35, speed: 1.0 },
  joy: { stability: 0.36, similarity_boost: 0.8, style: 0.6, speed: 1.12, use_speaker_boost: true },
  curious: { stability: 0.4, similarity_boost: 0.8, style: 0.45, speed: 1.04 },
  concerned: { stability: 0.6, similarity_boost: 0.8, style: 0.25, speed: 0.85 },
  surprised: { stability: 0.32, similarity_boost: 0.8, style: 0.7, speed: 1.15, use_speaker_boost: true },
};
// The way of talking nudges the emotion's settings: [stability offset, speed offset].
const toneShift = { cheerful: [0, 0], gentle: [0.05, -0.06], cool: [0.1, -0.02], polite: [0.05, 0] };

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const cleanEmotion = (v) => (Object.hasOwn(voices, v) ? v : 'neutral');
export const cleanTone = (v) => (Object.hasOwn(styles, v) ? v : 'cheerful');

/** voice_settings for one line, always within the ranges ElevenLabs accepts. */
export function voiceSettings(emotion, tone) {
  const base = voices[cleanEmotion(emotion)];
  const [dStab, dSpeed] = toneShift[cleanTone(tone)];
  return {
    ...base,
    stability: clamp(+(base.stability + dStab).toFixed(2), 0.25, 0.75),
    speed: clamp(+(base.speed + dSpeed).toFixed(2), 0.7, 1.2),
  };
}

async function elevenlabs(text, emotion, tone) {
  const voice = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';
  const model = process.env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5';
  if (!/^[A-Za-z0-9]{1,64}$/.test(voice)) throw Object.assign(new Error('bad_voice_id'), { status: 500 });
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: model, voice_settings: voiceSettings(emotion, tone) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw Object.assign(new Error(`elevenlabs_${response.status}`), { status: 502 });
  return Buffer.from(await response.arrayBuffer());
}

async function openai(text, tone, emotion) {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: `Bearer ${openaiKey()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts',
      voice: process.env.OPENAI_TTS_VOICE || 'coral',
      input: text,
      instructions: [styles[cleanTone(tone)], feelings[cleanEmotion(emotion)]].filter(Boolean).join(' '),
      response_format: 'mp3',
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw Object.assign(new Error(`openai_tts_${response.status}`), { status: 502 });
  return Buffer.from(await response.arrayBuffer());
}

/** Speak `text`: ElevenLabs when configured, falling back to the OpenAI voice if it refuses. */
export async function synthesize(text, tone, emotion) {
  let voice = process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : 'openai';
  let audio;
  if (voice === 'elevenlabs') {
    // if ElevenLabs refuses (bad key, quota), keep her talking with the OpenAI voice
    audio = await elevenlabs(text, emotion, tone).catch((error) => { console.warn('elevenlabs failed', error.message); voice = 'openai'; return null; });
  }
  audio ??= await openai(text, tone, emotion);
  return { audio, voice };
}
