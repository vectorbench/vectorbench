import { countView } from './hit.js';
import { contextFor } from './gl.js';
import { mountPulsar } from './pulsar.js';
import { mountLeaderboard } from './leaderboard.js';
import { installTips } from './tip.js';

countView();
installTips();
if (document.getElementById('favorites')) mountLeaderboard();

const html = document.documentElement;

// The 404 page names the address that was requested.
for (const el of document.querySelectorAll('[data-path]')) {
  let path = location.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {}
  el.textContent = path.length > 64 ? `${path.slice(0, 63)}…` : path;
}

const canvas = document.querySelector('.sky');
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// The GPU context is asked for now and the scene built once the page has
// painted, a little later: the GPU sets a new context up in the background,
// and the scene's first calls would otherwise wait for it, holding up the
// page's first paint and anything the visitor does (src/gl.js contextFor).
// The scene comes up from black over several seconds, so the wait isn't
// seen; the still scene (motion reduced) has no fade, so it doesn't wait.
const SET_UP_MS = still ? 0 : 400;

if (canvas && contextFor(canvas)) {
  requestAnimationFrame(() =>
    setTimeout(() => {
      const sky = mountPulsar(canvas, {
        still,
        // A settled frame with both beams crossing the sky diagonally.
        time: still ? 13 : undefined,
      });
      if (!sky) html.classList.add('no-sky');
    }, SET_UP_MS),
  );
} else {
  html.classList.add('no-sky');
}
