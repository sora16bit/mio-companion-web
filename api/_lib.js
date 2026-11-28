// Shared helpers for the serverless functions. Secret keys are read from environment variables only.

const WINDOW_MS = 10 * 60 * 1000;
const LIMIT_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_10_MIN || 120);
const hits = new Map(); // best effort, per function instance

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
  if (req.headers['x-demo-passcode'] !== expected) {
    res.status(401).json({ error: 'bad_passcode' });
    return false;
  }
  const client = String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim();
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
