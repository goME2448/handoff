// Loads the extension into a throwaway Chromium (never your own browser) and runs
// both halves of a move against a local test site: reading the page state on the
// way out, and restoring it on arrival.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-ext-'));

// Each page records the fragment its own first script saw, which is how the tests
// prove the marker is gone before any site code runs.
const seen = '<script>window.__seenHash = location.hash;</script>';
const paras = Array.from({ length: 300 }, (_, i) => `<p>Paragraph ${i}. ${'Lorem ipsum dolor sit amet. '.repeat(12)}</p>`).join('');
const pages = {
  '/long.html': `<!doctype html><head>${seen}</head><body><h1 id="sec">Top</h1>${paras}</body>`,
  '/video.html': `<!doctype html><head>${seen}</head><body><video id="v" src="clip.webm" width="640" muted></video><video src="clip.webm" width="80" muted></video></body>`,
};

let server, base, ctx, sw;

before(async () => {
  // Range support matters: a browser can only seek a video the server serves in pieces.
  const clip = fs.readFileSync(path.join(here, 'site/clip.webm'));
  server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (pages[p]) return res.writeHead(200, { 'Content-Type': 'text/html' }).end(pages[p]);
    if (p !== '/clip.webm') return res.writeHead(404).end();
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const a = m ? +m[1] : 0;
    const b = m && m[2] ? +m[2] : clip.length - 1;
    res.writeHead(m ? 206 : 200, {
      'Content-Type': 'video/webm',
      'Accept-Ranges': 'bytes',
      'Content-Length': b - a + 1,
      ...(m && { 'Content-Range': `bytes ${a}-${b}/${clip.length}` }),
    });
    res.end(clip.subarray(a, b + 1));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  // A test copy of the extension: a dummy config, and two helpers exposed to the test.
  const ext = path.join(tmp, 'ext');
  fs.cpSync(path.join(here, '../extension'), ext, { recursive: true });
  fs.writeFileSync(path.join(ext, 'config.js'), "export const RECEIVER = 'http://127.0.0.1:1/open';\nexport const TOKEN = 't';\n");
  fs.appendFileSync(path.join(ext, 'background.js'), '\nself.__t = { withState, pageState };\n');

  ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
    headless: true,
    channel: 'chromium',
    viewport: { width: 1200, height: 800 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent('serviceworker');
});

after(async () => {
  await ctx?.close();
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const capture = (url) =>
  sw.evaluate(async (u) => {
    const t = (await chrome.tabs.query({})).find((x) => x.url === u);
    return (await chrome.scripting.executeScript({ target: { tabId: t.id }, func: self.__t.pageState }))[0].result;
  }, url);
const mark = (url, state) => sw.evaluate(([u, s]) => self.__t.withState(u, s), [url, state]);
const depth = (page) => page.evaluate(() => scrollY / (document.documentElement.scrollHeight - innerHeight));
const arrive = async (url, viewport) => {
  const page = await ctx.newPage();
  if (viewport) await page.setViewportSize(viewport);
  await page.goto(url);
  await page.waitForTimeout(2500);
  return page;
};

test('reads scroll depth on the way out and carries it in the fragment', async () => {
  const page = await ctx.newPage();
  await page.goto(`${base}/long.html`);
  await page.evaluate(() => scrollTo(0, 0.6 * (document.documentElement.scrollHeight - innerHeight)));
  const state = await capture(`${base}/long.html`);
  assert.ok(Math.abs(state.frac - 0.6) < 0.01, JSON.stringify(state));
  assert.equal(await mark(`${base}/long.html`, state), `${base}/long.html#__handoff__=0.6000,0`);
});

test('a page that could not be read travels as a plain link', async () => {
  assert.equal(await mark(`${base}/long.html`, null), `${base}/long.html`);
});

test('on arrival the marker is gone before site code runs, and the depth comes back in a narrower window', async () => {
  const page = await arrive(`${base}/long.html#__handoff__=0.6000,0`, { width: 700, height: 900 });
  assert.equal(await page.evaluate(() => window.__seenHash), '');
  assert.equal(page.url(), `${base}/long.html`);
  assert.ok(Math.abs((await depth(page)) - 0.6) < 0.02);
});

test('a link that already had an #anchor keeps it', async () => {
  const page = await arrive(await mark(`${base}/long.html#sec`, { frac: 0.3, time: 0 }));
  assert.deepEqual(await page.evaluate(() => [window.__seenHash, location.hash]), ['#sec', '#sec']);
  assert.ok(Math.abs((await depth(page)) - 0.3) < 0.02);
});

test('scrolling yourself on arrival stops the restore', async () => {
  const page = await ctx.newPage();
  await page.goto(`${base}/long.html#__handoff__=0.6000,0`);
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, -3000);
  await page.waitForTimeout(4500);
  assert.ok((await depth(page)) < 0.5);
});

test('video time goes out with the page and the biggest player seeks to it on arrival', async () => {
  const page = await ctx.newPage();
  await page.goto(`${base}/video.html`);
  await page.evaluate(async () => {
    const v = document.getElementById('v');
    if (v.readyState < 1) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
    v.currentTime = 12.5;
    await new Promise((r) => v.addEventListener('seeked', r, { once: true }));
  });
  const state = await capture(`${base}/video.html`);
  assert.ok(Math.abs(state.time - 12.5) < 0.1, JSON.stringify(state));
  const there = await arrive(await mark(`${base}/video.html`, state));
  const [big, small] = await there.evaluate(() => [...document.querySelectorAll('video')].map((v) => v.currentTime));
  assert.ok(Math.abs(big - 12) < 0.5, `big player at ${big}`);
  assert.equal(small, 0);
});

test('YouTube gets its own t= parameter instead of a marker', async () => {
  assert.equal(await mark('https://www.youtube.com/watch?v=abc', { frac: 0, time: 95.7 }), 'https://www.youtube.com/watch?v=abc&t=95s');
  assert.equal(await mark('https://www.youtube.com/watch?v=abc&t=10s', { frac: 0, time: 300 }), 'https://www.youtube.com/watch?v=abc&t=300s');
});
