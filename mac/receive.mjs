#!/usr/bin/env node
// Receives tabs from the PC and opens them in this Mac's Chrome. Runs under
// launchd (io.thornlabs.handoff). Listens ONLY on the Mac's tailnet address, so
// nothing on the local network or the internet can reach it, and every request
// must carry the shared token that install.sh generates.
//
// Settings come from config.json and token beside this file (both written by
// install.sh); HANDOFF_DIR points elsewhere, which is how the tests run it.
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const dir = process.env.HANDOFF_DIR || path.dirname(fileURLToPath(import.meta.url));
const { bind, port, chrome } = JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8'));
const TOKEN = Buffer.from(readFileSync(path.join(dir, 'token'), 'utf8').trim());
const MAX_BODY = 256 * 1024;

const tokenOk = (header) => {
  const got = Buffer.from(String(header || '').replace(/^Bearer /, ''));
  return got.length === TOKEN.length && timingSafeEqual(got, TOKEN);
};

const server = http.createServer((req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  if (req.method !== 'POST' || req.url !== '/open') return send(404, { ok: false });
  if (!tokenOk(req.headers.authorization)) return send(401, { ok: false, error: 'bad token' });

  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > MAX_BODY) req.destroy();
  });
  req.on('end', () => {
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      return send(400, { ok: false, error: 'bad json' });
    }
    const urls = Array.isArray(msg?.urls) ? msg.urls : [];
    const clean = urls.filter((u) => typeof u === 'string' && u.length <= 8192 && /^https?:\/\/[^\s]+$/.test(u));
    if (!clean.length || clean.length !== urls.length || clean.length > 200) {
      return send(400, { ok: false, error: 'refused: expected 1 to 200 http(s) URLs' });
    }
    // Calling Chrome's binary (not `open`) so --new-window works: with Chrome
    // already running, this process hands the URLs to it and exits. No shell, and
    // `--` stops Chrome reading anything after it as a switch. Detached so a cold
    // start of Chrome doesn't become a child of this server.
    const args = [...(msg.newWindow === true ? ['--new-window'] : []), '--', ...clean];
    const child = spawn(chrome, args, { detached: true, stdio: 'ignore' });
    child.once('spawn', () => {
      child.unref();
      send(200, { ok: true, sent: clean.length });
    });
    child.once('error', (e) => send(500, { ok: false, error: e.message }));
  });
});

server.listen(port, bind, () => console.log(`handoff receiver on ${bind}:${server.address().port}`));
