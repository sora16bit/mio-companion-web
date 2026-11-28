// Mio's voice as MP3 for the avatar to lip-sync: ElevenLabs when configured, otherwise OpenAI text-to-speech.
import { guard, fail } from './_lib.js';
import { synthesize } from './_tts.js';

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  try {
    const text = String(req.body?.text || '').slice(0, 600);
    if (!text.trim()) return res.status(400).json({ error: 'empty_text' });
    const { audio, voice } = await synthesize(text, req.body?.tone, req.body?.emotion);
    res.setHeader('content-type', 'audio/mpeg');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-voice', voice);
    res.status(200).send(audio);
  } catch (error) {
    fail(res, error);
  }
}
