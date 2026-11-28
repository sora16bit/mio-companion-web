// One request for a spoken turn: transcribe -> companion turn -> voice for the first sentence.
// Streams newline-delimited JSON so the browser can show what it heard before the reply is ready:
//   {"user": "..."}  then  {"turn": {...}}  then  {"audio": "<base64 mp3>", "voice": "...", "part": "<first sentence>"}
// Any stage after the first may fail without losing the earlier ones; a final {"error": "..."} line reports it.
import { guard, fail } from './_lib.js';
import { transcribe } from './_stt.js';
import { runTurn } from './_turn.js';
import { synthesize } from './_tts.js';

/** First spoken chunk: the first sentence, merged with the next when it is very short (mirrors sentences() in app.js). */
export function firstChunk(text) {
  const parts = (String(text).match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [String(text)]).map((p) => p.trim()).filter(Boolean);
  let out = parts[0] || '';
  for (let i = 1; i < parts.length && (out.length < 14 || parts[i].length < 10); i++) out += ' ' + parts[i];
  return out;
}

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  const b = req.body || {};
  let started = false;
  const line = (value) => {
    if (!started) { res.status(200); res.setHeader('content-type', 'application/x-ndjson'); res.setHeader('cache-control', 'no-store'); started = true; }
    res.write(JSON.stringify(value) + '\n');
  };
  try {
    const t0 = Date.now();
    const text = await transcribe({ audio: b.audio, mime: b.mime, language: b.language, name: b.name });
    line({ user: text, ms: Date.now() - t0 });
    if (!text) return res.end();
    const turn = await runTurn({ ...b, audio: undefined, kind: 'chat', message: text });
    line({ turn });
    if (turn.text) {
      const part = firstChunk(turn.text);
      try {
        const { audio, voice } = await synthesize(part, b.tone, turn.emotion);
        line({ audio: audio.toString('base64'), voice, part });
      } catch (error) {
        console.warn('talk tts failed', error?.message); // the browser falls back to /api/tts and then its own voice
      }
    }
    res.end();
  } catch (error) {
    if (started) { line({ error: String(error?.message || 'failed').slice(0, 120) }); res.end(); } else fail(res, error);
  }
}
