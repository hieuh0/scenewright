// Tiny local log server for the UI-extension spike. Listens on 127.0.0.1 only.
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';

const PORT = 8200;
const LOG = new URL('./spike-log.jsonl', import.meta.url);

createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  // Let the signed-in Flow page post a generated image straight to this local server.
  if (req.headers.origin === 'https://flow.google.com') {
    res.setHeader('Access-Control-Allow-Origin', 'https://flow.google.com');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method === 'GET' && req.url === '/health') return res.end('{"ok":true}');
  if (req.method === 'POST' && req.url === '/log') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        const entry = { at: new Date().toISOString(), ...JSON.parse(body) };
        appendFileSync(LOG, JSON.stringify(entry) + '\n');
        console.log(entry.event, entry.summary ?? '');
        res.end('{"ok":true}');
      } catch (e) {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: String(e) }));
      }
    });
    return;
  }
  if (req.method === 'POST' && req.url.startsWith('/upload')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[q.get('mime')] || 'bin';
    const name = (q.get('name') || 'image').replace(/[^\w.-]/g, '_');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const dir = new URL('./downloads/', import.meta.url);
      mkdirSync(dir, { recursive: true });
      const file = new URL(`${name}.${ext}`, dir);
      const buf = Buffer.concat(chunks);
      writeFileSync(file, buf);
      console.log('saved', file.pathname, buf.length);
      res.end(JSON.stringify({ ok: true, file: file.pathname, bytes: buf.length }));
    });
    return;
  }
  res.statusCode = 404;
  res.end('{"ok":false}');
}).listen(PORT, '127.0.0.1', () => console.log(`spike log server on http://127.0.0.1:${PORT}`));
