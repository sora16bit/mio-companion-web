// Which services are configured (booleans only) and whether the passcode is right.
export default function handler(req, res) {
  const passcodeOk = Boolean(process.env.DEMO_PASSCODE) && req.headers['x-demo-passcode'] === process.env.DEMO_PASSCODE;
  res.setHeader('cache-control', 'no-store');
  res.status(200).json({
    passcodeOk,
    openai: Boolean(process.env.OPENAI_API_KEY),
    tts: Boolean(process.env.ELEVENLABS_API_KEY || process.env.OPENAI_API_KEY),
    voice: process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : 'openai',
  });
}
