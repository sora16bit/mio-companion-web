import { createHash, timingSafeEqual } from 'node:crypto';

// Shared helpers for the serverless functions. Secret keys are read from environment variables only.

const WINDOW_MS = 10 * 60 * 1000;
// A venue's Wi-Fi puts everyone behind one address, and one active session alone makes ~200 requests in 10 minutes
// (screen glances, turns, a voice request per sentence), so these limits are per-venue rather than per-person.
const LIMIT_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_10_MIN || 2400);
const MAX_BAD_PER_WINDOW = Number(process.env.MAX_BAD_PASSCODES_PER_10_MIN || 400);
const hits = new Map(); // best effort, per function instance
const bad = new Map(); // wrong-passcode attempts per client

const digest = (value) => createHash('sha256').update(String(value)).digest();
/** Constant-time passcode comparison (false when none is configured). */
export function passcodeMatches(given) {
  const expected = process.env.DEMO_PASSCODE;
  if (!expected || typeof given !== 'string') return false;
  return timingSafeEqual(digest(given), digest(expected));
}

export function clientId(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
}

/** Count a wrong passcode; true once this client has made too many. Also forgets idle clients so the maps stay small. */
export function tooManyBadAttempts(client, failed) {
  const now = Date.now();
  if (hits.size + bad.size > 2000) {
    for (const map of [hits, bad]) for (const [key, list] of map) if (!list.length || now - list[list.length - 1] > WINDOW_MS) map.delete(key);
  }
  const recent = (bad.get(client) || []).filter((t) => now - t < WINDOW_MS);
  if (failed) recent.push(now);
  bad.set(client, recent);
  return recent.length > MAX_BAD_PER_WINDOW;
}

/** Reject requests without the demo passcode, and slow down bursts from one client. */
export function guard(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method_not_allowed' });
    return false;
  }
  const expected = process.env.DEMO_PASSCODE;
  if (!expected) {
    res.status(503).json({ error: 'passcode_not_configured' });
    return false;
  }
  const client = clientId(req);
  if (tooManyBadAttempts(client, false)) { res.status(429).json({ error: 'rate_limited' }); return false; } // locked out: even a right guess is refused
  if (!passcodeMatches(req.headers['x-demo-passcode'])) {
    if (tooManyBadAttempts(client, true)) res.status(429).json({ error: 'rate_limited' });
    else res.status(401).json({ error: 'bad_passcode' });
    return false;
  }
  const now = Date.now();
  const recent = (hits.get(client) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT_PER_WINDOW) {
    res.status(429).json({ error: 'rate_limited' });
    return false;
  }
  recent.push(now);
  hits.set(client, recent);
  return true;
}

export function openaiKey() {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw Object.assign(new Error('openai_not_configured'), { status: 503 });
  return key;
}

export function fail(res, error) {
  const status = error?.status || 500;
  res.status(status).json({ error: String(error?.message || 'failed').slice(0, 120) });
}
