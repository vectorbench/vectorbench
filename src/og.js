// Entry for the Open Graph capture page (scripts/assets.mjs). Renders one
// settled frame of the same scene the site uses.

import { mountPulsar } from './pulsar.js';

const params = new URLSearchParams(location.search);
const time = Number(params.get('t') ?? 13);
// Where the star sits: off to the side for the wordmark, or centered (the avatar).
const anchor = (params.get('anchor') ?? '0.36,0.1').split(',').map(Number);

// The avatar comes in closer, so the star and the feet of its beams fill the circle.
const distance = Number(params.get('distance') ?? 14);

mountPulsar(document.querySelector('canvas'), { still: true, interactive: false, time, anchor: () => anchor, distance });

document.fonts.ready.then(() => requestAnimationFrame(() => (window.__ready = true)));
