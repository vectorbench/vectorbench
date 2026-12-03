import { countView } from './hit.js';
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

const sky =
  canvas &&
  mountPulsar(canvas, {
    still,
    // A settled frame with both beams crossing the sky diagonally.
    time: still ? 13 : undefined,
  });

if (!sky) html.classList.add('no-sky');
