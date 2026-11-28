import { passcodeMatches, clientId, tooManyBadAttempts } from './_lib.js';

// Which services are configured (booleans only) and whether the passcode is right.
export default function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const given = req.headers['x-demo-passcode'];
  if (given && tooManyBadAttempts(clientId(req), false)) return res.status(429).json({ error: 'rate_limited' });
  const passcodeOk = passcodeMatches(given);
  // only a wrong attempt (a header was sent) counts against the client; a bare status call is free
  if (given && !passcodeOk && tooManyBadAttempts(clientId(req), true)) return res.status(429).json({ error: 'rate_limited' });
  res.status(200).json({
    passcodeOk,
    openai: Boolean(process.env.OPENAI_API_KEY),
    tts: Boolean(process.env.ELEVENLABS_API_KEY || process.env.OPENAI_API_KEY),
    voice: process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : 'openai',
  });
}
