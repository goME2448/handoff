#!/usr/bin/env node
// Native messaging host for the Handoff extension on the Mac. Chrome starts this
// once per send, writes one length-prefixed JSON message ({ urls, newWindow }) to
// stdin and reads one reply from stdout.
//
// install.sh swaps the line above for an absolute node path and ssh is called by
// absolute path too, because Chrome launches hosts with a bare PATH. It runs from
// Application Support rather than ~/Documents because macOS would otherwise ask
// Chrome for Documents access. Settings come from config.json beside this file.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = process.env.HANDOFF_DIR || path.dirname(fileURLToPath(import.meta.url));
const { pcSsh: PC, pcChrome: CHROME } = JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8'));
const MAX_URLS = 200;
const MAX_URL_LEN = 8192;

function readMessage() {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    process.stdin.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const len = buf.readUInt32LE(0);
      if (buf.length >= 4 + len) resolve(JSON.parse(buf.subarray(4, 4 + len).toString('utf8')));
    });
    process.stdin.on('end', () => reject(new Error('Chrome sent no message')));
  });
}

function reply(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]), () => process.exit(0));
}

// URLs travel on stdin into a bash array, never through a command string, so
// nothing in a URL is ever parsed by a shell. `nohup ... &` lets ssh return at
// once: when Chrome isn't already running on the PC, the chrome.exe started here
// becomes the browser itself and would otherwise hold the session open.
// The `--` stops Chrome reading anything after it as a switch.
function openOnPc(urls, newWindow) {
  const remote = `mapfile -t u; nohup "${CHROME}" ${newWindow ? '--new-window ' : ''}-- "\${u[@]}" >/dev/null 2>&1 & echo launched`;
  return new Promise((resolve) => {
    const ssh = spawn('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', PC, remote]);
    let out = '';
    let err = '';
    ssh.stdout.on('data', (d) => (out += d));
    ssh.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => ssh.kill(), 15000);
    ssh.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.includes('launched')) resolve({ ok: true, sent: urls.length });
      else resolve({ ok: false, error: (err.trim().split('\n').pop() || `ssh exited ${code}`).slice(0, 200) });
    });
    ssh.stdin.end(urls.join('\n') + '\n');
  });
}

try {
  const msg = await readMessage();
  const urls = Array.isArray(msg?.urls) ? msg.urls : [];
  const clean = urls.filter((u) => typeof u === 'string' && u.length <= MAX_URL_LEN && /^https?:\/\/[^\s]+$/.test(u));
  if (!clean.length || clean.length !== urls.length || clean.length > MAX_URLS) {
    reply({ ok: false, error: 'refused: expected 1 to 200 http(s) URLs' });
  } else {
    reply(await openOnPc(clean, msg.newWindow === true));
  }
} catch (e) {
  reply({ ok: false, error: String(e?.message || e) });
}
