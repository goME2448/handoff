// One extension for both machines. On the Mac, an extension can't run ssh, so
// sends go through a native messaging host (mac/send-to-pc.mjs) that opens the
// URLs in the PC's Chrome over SSH. On the PC, Windows is on the tailnet, so the
// extension posts straight to the Mac's receiver (mac/receive.mjs) with the
// shared token from config.js, which install.sh writes and git ignores.
import { RECEIVER, TOKEN } from './config.js';

const HOST = 'io.thornlabs.handoff';

const other = chrome.runtime.getPlatformInfo().then((p) => (p.os === 'mac' ? 'PC' : 'Mac'));

// Only web pages survive the trip: chrome:// and file:// URLs mean nothing on the
// other machine, and Chrome refuses to open chrome:// pages from a command line.
const sendable = (tab) => /^https?:\/\//.test(tab.url || '');

async function flash(text, color, title) {
  const idle = (await labels()).tab;
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  if (title) chrome.action.setTitle({ title });
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: idle });
  }, title ? 8000 : 1500);
}

async function deliver(urls, newWindow) {
  const { os } = await chrome.runtime.getPlatformInfo();
  if (os === 'mac') return chrome.runtime.sendNativeMessage(HOST, { urls, newWindow });
  const r = await fetch(RECEIVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ urls, newWindow }),
    signal: AbortSignal.timeout(8000),
  });
  return r.json();
}

// Read where you are on each page just before it leaves: how far down (as a
// fraction, since the other machine's window is a different size) and the time on
// the biggest video that has started. A page that can't be read (the Web Store,
// a hung tab) just travels without it.
function pageState() {
  const max = document.documentElement.scrollHeight - innerHeight;
  const v = [...document.querySelectorAll('video')]
    .filter((x) => x.currentTime > 0)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  return { frac: max > 0 ? scrollY / max : 0, time: v ? v.currentTime : 0 };
}

async function readState(tab) {
  const timeout = new Promise((r) => setTimeout(() => r(null), 800));
  const read = chrome.scripting
    .executeScript({ target: { tabId: tab.id }, func: pageState })
    .then(([r]) => r?.result ?? null)
    .catch(() => null);
  return Promise.race([read, timeout]);
}

// Carries the state in the link. YouTube gets its own t= parameter, because its
// player sets its own start time and would undo an outside seek; everything else
// gets a #fragment marker that restore.js removes on arrival.
function withState(url, s) {
  if (!s) return url;
  const u = new URL(url);
  let time = s.time > 1 ? Math.floor(s.time) : 0;
  const youtube = /(^|\.)youtube\.com$/.test(u.hostname) && u.pathname === '/watch';
  if (youtube && time) {
    u.searchParams.set('t', `${time}s`);
    time = 0;
  }
  const frac = s.frac > 0.005 ? Math.min(s.frac, 1) : 0;
  if (!frac && !time) return u.toString();
  return `${u.toString()}${u.hash ? '' : '#'}__handoff__=${frac.toFixed(4)},${time}`;
}

// Moves, not copies: the tabs close here only after the other machine says it
// opened them, so a failed send leaves everything where it was.
async function move(tabs, newWindow) {
  const going = tabs.filter(sendable);
  if (!going.length) return flash('none', '#888', 'Nothing to send: only web pages can move.');
  const states = await Promise.all(going.map(readState));
  const urls = going.map((t, i) => withState(t.url, states[i]));
  let res;
  try {
    res = await deliver(urls, newWindow);
  } catch (e) {
    res = { ok: false, error: String(e?.message || e) };
  }
  if (!res?.ok) return flash('!', '#c0392b', `Could not reach the ${await other}: ${res?.error || 'no answer'}`);
  await chrome.tabs.remove(going.map((t) => t.id));
  flash('✓', '#2e8b57');
}

// "This tab" means every highlighted tab, so shift-clicking several tabs and
// pressing the shortcut sends the whole selection.
const selectedTabs = () => chrome.tabs.query({ highlighted: true, lastFocusedWindow: true });
const windowTabs = () => chrome.tabs.query({ lastFocusedWindow: true });

// Menu titles carry the current shortcut. They are rebuilt every time the worker
// starts (install, browser start, and each wake), because a shortcut can be
// rebound at chrome://extensions/shortcuts and Chrome sends no event for that.
async function labels() {
  const to = await other;
  const keys = Object.fromEntries((await chrome.commands.getAll()).map((c) => [c.name, c.shortcut]));
  const label = (text, cmd) => (keys[cmd] ? `${text}   (${keys[cmd]})` : text);
  return { tab: label(`Move this tab to the ${to}`, 'send-tab'), window: label(`Move this window to the ${to}`, 'send-window') };
}

async function buildMenus() {
  const l = await labels();
  chrome.action.setTitle({ title: l.tab });
  await chrome.contextMenus.removeAll();
  for (const ctx of ['page', 'action']) {
    chrome.contextMenus.create({ id: `tab-${ctx}`, title: l.tab, contexts: [ctx] });
    chrome.contextMenus.create({ id: `window-${ctx}`, title: l.window, contexts: [ctx] });
  }
}
buildMenus();

chrome.action.onClicked.addListener(async () => move(await selectedTabs(), false));
chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === 'send-tab') move(await selectedTabs(), false);
  if (cmd === 'send-window') move(await windowTabs(), true);
});
chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId.startsWith('tab-')) move(await selectedTabs(), false);
  if (info.menuItemId.startsWith('window-')) move(await windowTabs(), true);
});
