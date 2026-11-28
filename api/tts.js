// Mio's voice as MP3 for the avatar to lip-sync: ElevenLabs when configured, otherwise OpenAI text-to-speech.
import { guard, openaiKey, fail } from './_lib.js';

const styles = {
  cheerful: 'Speak like a cheerful, friendly young woman chatting with a close friend: bright, warm, natural pace.',
  gentle: 'Speak softly and warmly, calm and kind, unhurried.',
  cool: 'Speak calmly and evenly, relaxed and understated, a little dry.',
  polite: 'Speak politely and clearly, warm and attentive.',
};

async function elevenlabs(text) {
  const voice = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';
  const model = process.env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5';
  if (!/^[A-Za-z0-9]{1,64}$/.test(voice)) throw Object.assign(new Error('bad_voice_id'), { status: 500 });
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35 } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw Object.assign(new Error(`elevenlabs_${response.status}`), { status: 502 });
  return Buffer.from(await response.arrayBuffer());
}

async function openai(text, tone) {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: `Bearer ${openaiKey()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts',
      voice: process.env.OPENAI_TTS_VOICE || 'coral',
      input: text,
      instructions: styles[tone] || styles.cheerful,
      response_format: 'mp3',
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw Object.assign(new Error(`openai_tts_${response.status}`), { status: 502 });
  return Buffer.from(await response.arrayBuffer());
}

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  try {
    const text = String(req.body?.text || '').slice(0, 600);
    if (!text.trim()) return res.status(400).json({ error: 'empty_text' });
    let voice = process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : 'openai';
    let audio;
    if (voice === 'elevenlabs') {
      // if ElevenLabs refuses (bad key, quota), keep her talking with the OpenAI voice
      audio = await elevenlabs(text).catch((error) => { console.warn('elevenlabs failed', error.message); voice = 'openai'; return null; });
    }
    audio ??= await openai(text, req.body?.tone);
    res.setHeader('content-type', 'audio/mpeg');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-voice', voice);
    res.status(200).send(audio);
  } catch (error) {
    fail(res, error);
  }
}
