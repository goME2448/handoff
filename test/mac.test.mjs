// The two Mac-side programs, run on their own: the receiver (PC -> Mac) against a
// stand-in for Chrome that records what it was asked to open, and the native host
// (Mac -> PC) fed the same framed messages Chrome sends.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-mac-'));
const opened = path.join(dir, 'opened');
const fakeChrome = path.join(dir, 'chrome');
let receiver, base;

before(async () => {
  fs.writeFileSync(fakeChrome, `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'token'), 'test-token\n');
  // pcSsh is this machine with no key for it, so a send fails fast and offline.
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ bind: '127.0.0.1', port: 0, chrome: fakeChrome, pcSsh: 'nobody@127.0.0.1', pcChrome: 'chrome.exe' }),
  );
  receiver = spawn(process.execPath, [path.join(here, '../mac/receive.mjs')], { env: { ...process.env, HANDOFF_DIR: dir } });
  base = await new Promise((resolve, reject) => {
    receiver.stdout.on('data', (d) => {
      const m = /on (\S+)/.exec(String(d));
      if (m) resolve(`http://${m[1]}`);
    });
    receiver.on('exit', (code) => reject(new Error(`receiver exited ${code}`)));
  });
});

after(() => {
  receiver?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (body, { token = 'test-token', route = '/open' } = {}) =>
  fetch(base + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

test('receiver: unknown routes are a 404', async () => {
  assert.equal((await post({ urls: ['https://a.example/'] }, { route: '/' })).status, 404);
});

test('receiver: a wrong token is refused', async () => {
  assert.equal((await post({ urls: ['https://a.example/'] }, { token: 'nope' })).status, 401);
});

test('receiver: anything but http(s) links is refused, and one bad link refuses the batch', async () => {
  for (const urls of [[], ['--kiosk'], ['javascript:alert(1)'], ['https://a.example/ b'], ['https://ok.example/', 'file:///etc/passwd']]) {
    assert.equal((await post({ urls })).status, 400, JSON.stringify(urls));
  }
});

test('receiver: links reach Chrome as plain arguments after a switch terminator', async () => {
  fs.rmSync(opened, { force: true });
  const urls = ['https://a.example/?x=1&y=$(whoami)', 'https://b.example/#frag'];
  const res = await post({ urls, newWindow: true });
  assert.equal(res.status, 200);
  for (let i = 0; i < 40 && !fs.existsSync(opened); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(fs.readFileSync(opened, 'utf8').trim().split('\n'), ['--new-window', '--', ...urls]);
});

// Chrome's native messaging framing: a 4-byte little-endian length, then JSON.
function host(message) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(here, '../mac/send-to-pc.mjs')], { env: { ...process.env, HANDOFF_DIR: dir } });
    let out = Buffer.alloc(0);
    p.stdout.on('data', (d) => (out = Buffer.concat([out, d])));
    p.on('close', () => resolve(JSON.parse(out.subarray(4).toString())));
    const body = Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    p.stdin.end(Buffer.concat([head, body]));
  });
}

test('host: refuses anything but http(s) links without touching the network', async () => {
  const reply = await host({ urls: ['https://ok.example/', '--headless'], newWindow: false });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /refused/);
});

test('host: a PC that cannot be reached comes back as an error, so the tabs stay put', async () => {
  const reply = await host({ urls: ['https://ok.example/'], newWindow: false });
  assert.equal(reply.ok, false);
  assert.ok(reply.error.length > 0);
});
