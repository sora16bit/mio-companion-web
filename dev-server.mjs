// Local stand-in for Vercel: serves public/ and runs api/*.js handlers. Reads .env.local if present.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

if (existsSync('.env.local')) for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.vrm': 'model/gltf-binary', '.vrma': 'model/gltf-binary', '.png': 'image/png' };
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const name = url.pathname.slice(5).replace(/[^a-z]/g, '');
    const chunks = []; for await (const c of req) chunks.push(c);
    try { req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : {}; } catch { res.statusCode = 400; return res.end('bad json'); }
    const shim = { status(code) { res.statusCode = code; return shim; }, setHeader: (k, v) => res.setHeader(k, v),
      json(v) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); }, send(v) { res.end(v); }, write(v) { return res.write(v); }, end(v) { res.end(v); } };
    try { await (await import(`./api/${name}.js`)).default(req, shim); } catch (e) { res.statusCode = 500; res.end(String(e)); }
    return;
  }
  const file = normalize(join('public', url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith('public')) { res.statusCode = 403; return res.end(); }
  try { await stat(file); res.setHeader('content-type', types[extname(file)] || 'application/octet-stream'); res.end(await readFile(file)); }
  catch { res.statusCode = 404; res.end('not found'); }
}).listen(Number(process.env.PORT || 4400), '127.0.0.1', () => console.log('http://127.0.0.1:' + (process.env.PORT || 4400)));
