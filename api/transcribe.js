// Hold-to-talk: browser audio in, text out.
import { guard, openaiKey, fail } from './_lib.js';

const MODEL = process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe';

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  try {
    const { audio = '', mime = 'audio/webm', language = 'en' } = req.body || {};
    const bytes = Buffer.from(String(audio), 'base64');
    if (!bytes.length || bytes.length > 3_000_000) return res.status(400).json({ error: 'bad_audio' });
    const form = new FormData();
    form.append('model', MODEL);
    form.append('language', language === 'ja' ? 'ja' : 'en');
    form.append('file', new Blob([bytes], { type: mime }), mime.includes('wav') ? 'speech.wav' : 'speech.webm');
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { authorization: `Bearer ${openaiKey()}` },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json();
    if (!response.ok) return res.status(502).json({ error: `openai_${response.status}` });
    res.status(200).json({ text: String(payload.text || '').trim() });
  } catch (error) {
    fail(res, error);
  }
}
