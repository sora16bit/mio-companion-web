// Mio's voice: ElevenLabs text-to-speech, returned as MP3 for the avatar to lip-sync.
import { guard, fail } from './_lib.js';

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  try {
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) return res.status(503).json({ error: 'tts_not_configured' });
    const voice = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';
    const model = process.env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5';
    if (!/^[A-Za-z0-9]{1,64}$/.test(voice)) return res.status(500).json({ error: 'bad_voice_id' });
    const text = String(req.body?.text || '').slice(0, 600);
    if (!text.trim()) return res.status(400).json({ error: 'empty_text' });
    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35 } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return res.status(502).json({ error: `elevenlabs_${response.status}` });
    const audio = Buffer.from(await response.arrayBuffer());
    res.setHeader('content-type', 'audio/mpeg');
    res.setHeader('cache-control', 'no-store');
    res.status(200).send(audio);
  } catch (error) {
    fail(res, error);
  }
}
