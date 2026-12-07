// Runs at document_start on every web page and returns at once unless the URL
// carries a handoff marker (added by background.js when a tab moves machines).
// The marker rides in the #fragment, which browsers never send to the server, and
// it is removed here before any of the page's own scripts run, so the site never
// sees it. Then it puts back how far down the page you were and the video time.
(() => {
  const MARK = '__handoff__=';
  const at = location.hash.indexOf(MARK);
  if (at === -1) return;
  const [frac, time] = location.hash.slice(at + MARK.length).split(',').map(Number);
  const hash = location.hash.slice(0, at);
  history.replaceState(history.state, '', location.pathname + location.search + (hash === '#' ? '' : hash));

  // The moment you scroll, click or press a key yourself, stop: pages that load
  // in pieces need a few tries, and those tries must never fight you.
  let yours = false;
  for (const ev of ['wheel', 'keydown', 'mousedown', 'touchstart']) {
    addEventListener(ev, () => (yours = true), { capture: true, passive: true, once: true });
  }

  // Scroll is a fraction of the page, not pixels: the other machine's window is a
  // different width, so the same text sits at a different pixel depth.
  if (frac > 0) {
    const scroll = () => {
      if (yours) return;
      const max = document.documentElement.scrollHeight - innerHeight;
      if (max > 0) scrollTo(0, Math.round(frac * max));
    };
    addEventListener('load', () => [0, 600, 1800, 4000].forEach((ms) => setTimeout(scroll, ms)));
  }

  if (time > 0) {
    const deadline = Date.now() + 15000;
    const seek = () => {
      const v = [...document.querySelectorAll('video')].sort(
        (a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
      )[0];
      if (v && v.readyState >= 1) v.currentTime = time;
      else if (v) v.addEventListener('loadedmetadata', () => (v.currentTime = time), { once: true });
      else if (Date.now() < deadline) setTimeout(seek, 500);
    };
    addEventListener('DOMContentLoaded', seek);
  }
})();
