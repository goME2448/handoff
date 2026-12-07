# Handoff

Move Chrome tabs between a Mac and a Windows PC with one keystroke. A tab lands on the other machine at the same scroll depth and video time, then closes on the machine it left.

Built for one specific desk: a Mac and a PC on the same [Tailscale](https://tailscale.com) network. It isn't packaged for other setups, but every piece is small and explained below.

## What it does

| | Mac | Windows |
|---|---|---|
| Move this tab (or every selected tab) | Control+Shift+P | Alt+Shift+P |
| Move the whole window | Control+Shift+O | Alt+Shift+O |

The same two actions sit on the toolbar button and in the right-click menu, labeled with their current shortcuts.

- **Moves, not copies.** Tabs close only after the other machine confirms it opened them. A failed send leaves everything where it was, and the toolbar badge says why.
- **Scroll depth and video time come along.** YouTube links get YouTube's own `t=` parameter.
- **Only web pages travel.** `chrome://` pages and local files have nothing to open on the other side.

## How it works

```mermaid
flowchart LR
  subgraph Mac
    MC[Chrome + extension]
    H[send-to-pc.mjs<br/>native messaging host]
    R[receive.mjs<br/>listens on the tailnet only]
  end
  subgraph PC
    W[WSL sshd]
    PCC[Chrome + extension]
  end
  MC -->|native messaging| H
  H -->|SSH over Tailscale| W
  W -->|chrome.exe| PCC
  PCC -->|HTTP POST + token, over Tailscale| R
  R -->|Chrome binary| MC
```

Both machines load the same extension. The two directions are built differently because the machines are.

**Mac to PC.** An extension can't run SSH, so it hands the links to a native messaging host (`mac/send-to-pc.mjs`), a small Node program Chrome starts on demand. The host connects over SSH to WSL on the PC and launches Windows' `chrome.exe`, which passes the links to the browser already running. The links travel on SSH's stdin into a bash array, never through a command string, so no part of a URL is ever parsed by a shell.

**PC to Mac.** Windows is on the tailnet itself, so the extension posts the links straight to a small receiver on the Mac (`mac/receive.mjs`, kept alive by launchd). The receiver:

- listens only on the Mac's Tailscale address, so nothing on the local network or the internet can reach it;
- requires a bearer token, generated at install and compared in constant time;
- accepts only `http(s)` links with no whitespace, at most 200 at once, and refuses the whole batch if any one is bad;
- starts Chrome with an argument list (no shell) after a `--` switch terminator, so a link can never be read as a Chrome flag.

**Scroll and video.** Just before a tab leaves, the extension reads how far down the page it is (as a fraction, since the other screen is a different size) and the time on the largest video that has started playing. That rides in the link's fragment as `#__handoff__=<depth>,<seconds>`. Browsers never send fragments to servers. On arrival, a content script that runs before any of the page's own scripts strips the marker with `history.replaceState`, so the site never sees it, then restores the position. It retries a few times while lazy content loads, and stops the moment you scroll, click or type.

**Logins don't travel.** Sessions are cookies kept by each browser. Copying them between machines is what session-stealing malware does, and sites increasingly treat a session that suddenly appears on a new machine as a hijack. Each machine signs in on its own.

## Layout

```
extension/   the Chrome extension (both machines load this one)
mac/         native host (Mac to PC), receiver (PC to Mac), launchd job
test/        tests; the extension runs in a throwaway Chromium
scripts/     icon generator
install.sh   installs the Mac side and copies the extension to the PC
```

## Setup

Needs Node on the Mac, `sshd` in WSL on the PC with the Mac's key authorized, and Tailscale on the Mac, in WSL and on Windows.

1. `cp handoff.config.example.json handoff.config.json` and fill in the addresses.
2. `./install.sh`
3. On each machine, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and pick the installed copy: `~/Library/Application Support/Handoff/extension` on the Mac, the `extensionDir` from the config on the PC.

## Tests

```
npm install
npm test
```

- **Extension:** capture and restore in headless Chromium against a local test page with a real video.
- **Receiver:** run against a stand-in for Chrome that records the arguments it was given.
- **Native host:** fed the same framed messages Chrome sends.

## License

MIT
