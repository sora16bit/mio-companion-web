// Hold-to-talk: browser audio in, text out.
import { guard, fail } from './_lib.js';
import { transcribe } from './_stt.js';

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  try {
    const { audio, mime, language, name } = req.body || {};
    res.status(200).json({ text: await transcribe({ audio, mime, language, name }) });
  } catch (error) {
    fail(res, error);
  }
}
