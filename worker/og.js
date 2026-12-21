// The link-preview pictures of the leaderboard and of each model's page:
//
//   /api/og/leaderboard.png        the leader (or leaders), their rating and
//                                  how many models are ranked
//   /api/og/models/<id>.png        the model's name, rank and rating
//
// 1200×630 PNGs, drawn here because the rank and rating change with every
// vote: a picture made at build time would be out of date within the hour.
// What a card shows comes from worker/seo.js (cardOf), which also writes its
// address, with a version, into the page's og:image. A card is kept in this
// location's cache for KEEP_S seconds under that version, so a run of
// fetches draws it once.
//
// Only words and numbers: never a drawing, which beside a model's name would
// tell anyone which model drew it before they voted.
//
// The edge Worker (workers/edge) doesn't front these paths. Link previews
// fetch a picture once and keep their own copy, and the edge keys on the path
// alone, which would hand out an older card under a newer version.
//
// Set in Archivo, the site's face: static instances of the variable font the
// site uses (@fontsource-variable/archivo, archivo-latin-wdth-normal.woff2),
// because resvg reads neither WOFF2 nor a variable font's axes. Made with
// fontTools' instancer: Display is wdth 125 wght 200 (the site's headings),
// Text wdth 112 wght 440, Strong wdth 125 wght 540 (the wordmark and labels);
// each renamed to its own family. The sky behind is the site's scene with no
// wordmark (worker/og-sky.jpg, `npm run assets`).

import { markSvg } from '../src/brand.js';
import site from '../site.config.mjs';
import { cardOf, cardPath, openStandings } from './seo.js';
import { CARD, toPng } from './share.js';

export const OG_PATH = /^\/api\/og\/(?:models\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})|leaderboard)\.png$/;

// How long one location keeps a card it drew, and a browser or preview may.
const KEEP_S = 300;
const CACHE_CONTROL = `public, max-age=${KEEP_S}`;

const { width: W, height: H } = CARD;
const LEFT = 76;
const RIGHT = W - 76;
const COLORS = { flare: '#f6f9ff', ink: '#eef2fa', dust: '#8c95a8', beam: '#a9c8ff' };

const xml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const count = (n) => Number(n).toLocaleString('en-US');
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/* Measuring -------------------------------------------------------------- */

const u16 = (view, at) => view.getUint16(at);

/**
 * A TrueType font's advance widths, from its cmap (format 4) and hmtx, so a
 * line can be fitted to the card before resvg sets it. Kerning is left out:
 * it only ever narrows a line, so a line measured to fit does.
 */
export function fontMetrics(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = {};
  for (let i = 0; i < u16(view, 4); i++) {
    const at = 12 + 16 * i;
    tables[String.fromCharCode(...bytes.subarray(at, at + 4))] = view.getUint32(at + 8);
  }
  const unitsPerEm = u16(view, tables.head + 18);
  const metrics = u16(view, tables.hhea + 34);
  const advance = (glyph) => u16(view, tables.hmtx + 4 * Math.min(glyph, metrics - 1));

  const widths = new Map();
  const cmap = tables.cmap;
  for (let i = 0; i < u16(view, cmap + 2); i++) {
    const record = cmap + 4 + 8 * i;
    const sub = cmap + view.getUint32(record + 4);
    if (u16(view, sub) !== 4) continue;
    const segments = u16(view, sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + 2 * segments + 2;
    const deltas = starts + 2 * segments;
    const offsets = deltas + 2 * segments;
    for (let s = 0; s < segments; s++) {
      const start = u16(view, starts + 2 * s);
      const end = u16(view, ends + 2 * s);
      const delta = u16(view, deltas + 2 * s);
      const offset = u16(view, offsets + 2 * s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let glyph = offset ? u16(view, offsets + 2 * s + offset + 2 * (c - start)) : c;
        if (glyph) glyph = (glyph + delta) & 0xffff;
        if (glyph) widths.set(c, advance(glyph) / unitsPerEm);
      }
    }
    break;
  }
  return widths;
}

// A character the face hasn't got is set in DejaVu Sans, a little wider.
const MISSING = 0.62;

/** How wide a line is in px at `size`, with `tracking` (em) after each character. */
function measure(widths, text, size, tracking = 0) {
  const chars = [...text];
  return chars.reduce((sum, c) => sum + (widths.get(c.codePointAt(0)) ?? MISSING), 0) * size + tracking * size * Math.max(0, chars.length - 1);
}

/** The text cut, with an ellipsis, to fit `room` px. */
function cut(widths, text, size, room, tracking = 0) {
  const chars = [...text];
  while (chars.length > 1 && measure(widths, `${chars.join('')}…`, size, tracking) > room) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/**
 * The name's lines and size: one line as large as fits (up to 96px), else
 * two, broken at the space that best evens them out, else cut short.
 */
export function fitName(widths, name, room = RIGHT - LEFT) {
  const tracking = -0.035;
  const one = measure(widths, name, 1, tracking);
  const single = Math.min(96, Math.floor(room / one));
  if (single >= 60) return { size: single, lines: [name] };
  const words = name.split(' ');
  let best = null;
  for (let at = 1; at < words.length; at++) {
    const lines = [words.slice(0, at).join(' '), words.slice(at).join(' ')];
    const widest = Math.max(...lines.map((line) => measure(widths, line, 1, tracking)));
    if (!best || widest < best.widest) best = { lines, widest };
  }
  if (best) {
    const size = Math.min(72, Math.floor(room / best.widest));
    if (size >= 44) return { size, lines: best.lines };
  }
  const size = 44;
  const lines = best?.lines ?? [name];
  return { size, lines: lines.map((line) => (measure(widths, line, size, tracking) > room ? cut(widths, line, size, room, tracking) : line)) };
}

/* Drawing ---------------------------------------------------------------- */

const LABEL = 'font-family="Archivo Strong" font-size="18" letter-spacing="2.5"';
const FIGURE = { size: 84, tracking: -0.03 };

/**
 * A figure: its label in small capitals over its value, in the display face
 * (`small`: in a smaller size, for words), then `after` in the text face.
 */
function figure(widths, label, value, { after = '', small = false } = {}) {
  const size = small ? 52 : FIGURE.size;
  const width = Math.max(
    measure(widths.strong, label.toUpperCase(), 18, 2.5 / 18),
    measure(widths.display, value, size, FIGURE.tracking) + (after ? 12 + measure(widths.text, after, 34) : 0),
  );
  const draw = (x) => `<text x="${x}" y="488" ${LABEL} fill="${COLORS.dust}">${xml(label.toUpperCase())}</text>
<text x="${x}" y="566" font-family="Archivo Display" font-size="${size}" letter-spacing="${(FIGURE.tracking * size).toFixed(2)}" fill="${COLORS.ink}">${xml(value)}${
    after ? `<tspan dx="12" font-family="Archivo Text" font-size="34" letter-spacing="0" fill="${COLORS.dust}">${xml(after)}</tspan>` : ''
  }</text>`;
  return { width, draw };
}

/**
 * The card as SVG: the sky (a data: address of worker/og-sky.jpg), the
 * wordmark, a line in small capitals, the name or names as large as fits,
 * who makes it, and two figures.
 */
export function cardSvg(card, { sky, widths }) {
  const { display, text } = widths;
  const leaders = card.kind === 'leaderboard';
  const name = leaders ? list(card.leaders.map((m) => m.name)) : card.name;
  const makers = leaders ? [...new Set(card.leaders.map((m) => m.provider).filter(Boolean))] : [card.provider].filter(Boolean);
  const stealth = leaders ? card.leaders.length === 1 && card.leaders[0].prerelease : card.prerelease;
  const byline = [list(makers), stealth ? 'Stealth test model' : ''].filter(Boolean).join(' · ');
  const kicker = leaders ? (card.leaders.length === 1 ? 'No. 1 on the AI SVG leaderboard' : 'Joint No. 1 on the AI SVG leaderboard') : 'AI SVG leaderboard';

  const fitted = fitName(display, name);
  const first = 248 + Math.round(fitted.size * 0.74);
  const lineHeight = Math.round(fitted.size * 0.98);
  const names = fitted.lines
    .map((line, i) => `<text x="${LEFT - 4}" y="${first + i * lineHeight}" font-family="Archivo Display" font-size="${fitted.size}" letter-spacing="${(-0.035 * fitted.size).toFixed(2)}" fill="${COLORS.flare}">${xml(line)}</text>`)
    .join('\n');
  const bylineSize = 30;
  const bylineText = byline && measure(text, byline, bylineSize) > RIGHT - LEFT ? cut(text, byline, bylineSize, RIGHT - LEFT) : byline;
  const bylineY = first + (fitted.lines.length - 1) * lineHeight + 54;

  const [one, two] = leaders
    ? [figure(widths, 'Rating', count(card.rating)), figure(widths, 'Models ranked', count(card.of))]
    : [
        card.rank ? figure(widths, 'Rank', String(card.rank), { after: `of ${count(card.of)}` }) : figure(widths, 'Rank', 'Not ranked yet', { small: true }),
        figure(widths, 'Rating', count(card.rating)),
      ];
  // The second figure starts past the first, whichever of its label and value is wider.
  const secondX = Math.round(LEFT + Math.max(220, one.width + 88));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<linearGradient id="shade" x1="0" y1="0" x2="1" y2="0">
<stop offset="0" stop-color="#000" stop-opacity="0.82"/>
<stop offset="0.42" stop-color="#000" stop-opacity="0.55"/>
<stop offset="0.85" stop-color="#000" stop-opacity="0.1"/>
</linearGradient>
</defs>
<rect width="${W}" height="${H}" fill="#000"/>
<image href="${sky}" width="${W}" height="${H}"/>
<rect width="${W}" height="${H}" fill="url(#shade)"/>
${markSvg({ attrs: `x="${LEFT - 10}" y="52" width="56" height="56"` })}
<text x="${LEFT + 54}" y="91" font-family="Archivo Strong" font-size="32" letter-spacing="0.3" fill="${COLORS.ink}">${xml(site.name)}</text>
<text x="${LEFT}" y="222" ${LABEL} fill="${COLORS.beam}">${xml(kicker.toUpperCase())}</text>
${names}
${bylineText ? `<text x="${LEFT}" y="${bylineY}" font-family="Archivo Text" font-size="${bylineSize}" fill="${COLORS.dust}">${xml(bylineText)}</text>` : ''}
${one.draw(LEFT)}
${two.draw(secondX)}
</svg>`;
}

/* Answering -------------------------------------------------------------- */

// The faces and the sky: imported on the first card asked for. Under
// `node --test` nothing bundles them, so a test hands them in (provideCardAssets).
let assets;

async function loadAssets() {
  const files = await Promise.all([
    import('./fonts/ArchivoDisplay.ttf'),
    import('./fonts/ArchivoText.ttf'),
    import('./fonts/ArchivoStrong.ttf'),
    import('./og-sky.jpg'),
  ]);
  const [display, text, strong, sky] = files.map((file) => new Uint8Array(file.default));
  return cardAssets({ display, text, strong, sky });
}

function base64(bytes) {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** The bytes of the three faces and the sky, as the drawing needs them. */
function cardAssets({ display, text, strong, sky }) {
  return {
    fonts: [display, text, strong],
    widths: { display: fontMetrics(display), text: fontMetrics(text), strong: fontMetrics(strong) },
    sky: `data:image/jpeg;base64,${base64(sky)}`,
  };
}

/** The faces' and the sky's bytes, ready-made: { display, text, strong, sky }. */
export function provideCardAssets(files) {
  assets = Promise.resolve(cardAssets(files));
}

/** The card as PNG bytes. */
export async function cardPng(card) {
  assets ??= loadAssets().catch((error) => {
    assets = undefined;
    throw error;
  });
  const { fonts, widths, sky } = await assets;
  return toPng(cardSvg(card, { sky, widths }), fonts);
}

// Cards being drawn in this isolate, so fetches that arrive together share one.
const drawing = new Map();

/**
 * The card for the leaderboard (no `id`) or a model, or null when there is
 * none: the board isn't open, there's no such model, or nobody is ranked.
 */
export async function ogPicture(url, env, ctx, { standings, id = null }) {
  const data = await openStandings(env, standings);
  const model = id ? data?.models.find((m) => m.id === id) : null;
  if (!data || (id && !model)) return null;
  const card = cardOf(data, model);
  if (!card) return null;

  const key = new Request(url.origin + cardPath(card), { method: 'GET' });
  const cache = globalThis.caches?.default;
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  if (hit) {
    // The cache hands a copy back with the zone's browser TTL (four hours) in
    // place of ours: browsers and previews are told KEEP_S again.
    const answer = new Response(hit.body, hit);
    answer.headers.set('Cache-Control', CACHE_CONTROL);
    return answer;
  }

  if (!drawing.has(key.url)) drawing.set(key.url, cardPng(card).finally(() => drawing.delete(key.url)));
  const png = await drawing.get(key.url);
  const response = new Response(png, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': CACHE_CONTROL, 'X-Content-Type-Options': 'nosniff' },
  });
  if (cache) ctx.waitUntil(cache.put(key, response.clone()).catch((error) => console.error('og: not cached:', error)));
  return response;
}
