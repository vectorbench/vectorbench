// Share links for a drawing whose model has been shown after a vote.
//
//   /s/<code>                     a page of link-preview tags (the model's name,
//                                 who submitted the drawing, the drawing as a
//                                 picture); a browser that opens it is sent on
//                                 to the arena
//   /api/share/<code>.png         the drawing as a picture, in its own shape
//   /api/share/card/<code>.png    the drawing on a wide card, for X, which
//                                 crops every picture to that shape
//   /api/share/<code>.mp4         a drawing that moves, as a short H.264 video
//                                 (Discord plays it in the embed); made on
//                                 the owner's machine, scripts/share-videos.mjs
//
// The code is ten random digits kept beside the drawing (the shares table).
// A drawing's id is in the address of every picture the arena deals, so a
// link built from the id would tell anyone which model drew a drawing before
// they voted. Only the answer to a vote carries a code (worker/index.js
// reveal). The first links were the id signed with the site's secret; those
// still open.

import site from '../site.config.mjs';
import { escapeHtml } from './seo.js';
import { createResvg } from './vendor/resvg-wasm.js';

const encoder = new TextEncoder();
const SIGNATURE = 20; // hex characters kept
const TOKEN = /^([0-9a-z-]{6,40})-([0-9a-f]{20})$/;

export const SHARE_CODE = /^\d{10}$/;

/** Ten random digits. */
export function newShareCode() {
  const [a, b] = crypto.getRandomValues(new Uint32Array(2));
  return String(a % 100000).padStart(5, '0') + String(b % 100000).padStart(5, '0');
}

// X shows a link's picture cropped to this shape, whatever shape it is.
export const CARD = { width: 1200, height: 630 };
// The longer side of the picture everything else shows, in the drawing's own
// shape. Discord and the rest show it at most ~500px wide; 800 stays sharp on
// a phone and draws in half the time 1200 did, at half the bytes.
const LONG_SIDE = 800;
const MARGIN = 24;
const PAPER = '#ffffff';
const VOID = '#000000';

async function sign(secret, entryId) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`vb-share:v1:${entryId}`)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, SIGNATURE);
}

export const shareToken = async (secret, entryId) => `${entryId}-${await sign(secret, entryId)}`;

/** The drawing id a token was made for, or null if we didn't make it. */
export async function readShareToken(secret, token) {
  const match = TOKEN.exec(String(token ?? ''));
  if (!match) return null;
  const expected = await sign(secret, match[1]);
  let different = 0;
  for (let i = 0; i < SIGNATURE; i++) different |= expected.charCodeAt(i) ^ match[2].charCodeAt(i);
  return different === 0 ? match[1] : null;
}

/**
 * "Submitted by @name on X / name on Discord" (X first), or null for a
 * drawing nobody is credited for.
 */
export function submittedBy(credit) {
  if (!credit) return null;
  const name = (c) => (c.platform === 'x' ? `@${c.handle} on X` : `${c.handle} on Discord`);
  const credits = [credit, credit.also].filter(Boolean).sort((a, b) => (a.platform === 'x' ? 0 : 1) - (b.platform === 'x' ? 0 : 1));
  return `Submitted by ${credits.map(name).join(' / ')}`;
}

// The share page's only script and style, allowed by hash in its CSP (sharePageCsp).
const SHARE_SCRIPT = `location.replace('/arena')`;
const SHARE_STYLE = `body{margin:0;min-height:100vh;display:grid;place-items:center;background:${VOID};color:#eef2fa;font:1rem system-ui,sans-serif}a{color:inherit}`;

let shareCsp;

/** The share page's Content-Security-Policy: its own script and style, nothing else. */
export async function sharePageCsp() {
  const hash = async (text) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))));
  shareCsp ??= `default-src 'none'; script-src 'sha256-${await hash(SHARE_SCRIPT)}'; style-src 'sha256-${await hash(SHARE_STYLE)}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  return shareCsp;
}

/**
 * The page a shared link opens. Link previews read its tags; a browser runs
 * its one line of script and lands in the arena.
 */
export function sharePage({ origin, token, model, prompt, credit, size, video = null, prerelease = false }) {
  const address = `${origin}/s/${token}`;
  const image = `${origin}/api/share/${token}.png`;
  const movie = `${origin}/api/share/${token}.mp4`;
  const card = `${origin}/api/share/card/${token}.png`;
  // The prompt always leads, so a preview says what was drawn; the credit follows it.
  const by = submittedBy(credit);
  const description = by ? `“${prompt}” · ${by}` : `“${prompt}”, generated as an SVG. Vote on SVGs like it in the ${site.name} Battle Room.`;
  // A stealth model's code name says what it is, as it does in the arena (src/tip.js).
  const title = prerelease ? `${model} · Stealth test model` : model;
  const e = escapeHtml;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)} · ${e(site.name)}</title>
<meta name="description" content="${e(description)}">
<meta name="robots" content="noindex">
<meta property="og:type" content="${video ? 'video.other' : 'website'}">
<meta property="og:site_name" content="${e(site.name)}">
<meta property="og:title" content="${e(title)}">
<meta property="og:description" content="${e(description)}">
<meta property="og:url" content="${e(address)}">
<meta property="og:image" content="${e(image)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${size.width}">
<meta property="og:image:height" content="${size.height}">
<meta property="og:image:alt" content="${e(`${model}’s SVG of “${prompt}”`)}">
${video ? `<meta property="og:video" content="${e(movie)}">
<meta property="og:video:secure_url" content="${e(movie)}">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="${video.width}">
<meta property="og:video:height" content="${video.height}">
` : ''}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${e(title)}">
<meta name="twitter:description" content="${e(description)}">
<meta name="twitter:image" content="${e(card)}">
<meta name="theme-color" content="${VOID}">
<script>${SHARE_SCRIPT}</script>
<style>${SHARE_STYLE}</style>
</head>
<body>
<p><a href="/arena">Open the ${e(site.name)} arena</a></p>
</body>
</html>
`;
}

/** Where the drawing's opening <svg …> tag ends, minding quoted values. */
function rootEnd(svg) {
  let quote = '';
  for (let at = 0; at < svg.length; at++) {
    const char = svg[at];
    if (quote) quote = char === quote ? '' : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return at;
  }
  return -1;
}

/** The drawing's opening tag and its own shape, as an <img> would work it out: its viewBox, else its size, else square. */
function measure(svg) {
  const end = rootEnd(svg);
  const root = svg.slice(0, end);
  const size = (name) => Number(root.match(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i'))?.[1]);
  const box = root.match(/\sviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)\s*["']/i);
  const [ownW, ownH] = box ? [Number(box[1]), Number(box[2])] : [size('width'), size('height')];
  let shape = ownW / ownH;
  // Nothing so long and thin that a preview would show a sliver.
  if (!(shape > 0)) shape = 1;
  shape = Math.min(2.5, Math.max(0.4, shape));
  return { end, root, box: Boolean(box), ownW, ownH, shape };
}

/**
 * The drawing on its own, w wide and h tall: its size replaced, its viewBox
 * scaling it to fit. It is drawn by itself and the picture placed on the
 * paper afterwards (placed), because the renderer crashes on some drawings
 * nested inside another <svg> that it draws fine alone (about one in ten).
 */
export function sizedSvg(svg, w, h) {
  let { end, root, box, ownW, ownH } = measure(svg);
  root = root.replace(/\s(?:x|y|width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  if (!box && ownW > 0 && ownH > 0) root += ` viewBox="0 0 ${ownW} ${ownH}"`;
  root += ` width="${w}" height="${h}"`;
  return `${root}${svg.slice(end)}`;
}

/** The drawing's picture (a PNG's data: address) on white paper at x, y, w wide and h tall. */
const placed = (href, x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${PAPER}"/>
<image href="${href}" x="${x}" y="${y}" width="${w}" height="${h}"/>`;

const frame = (width, height, inside) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
${inside}
</svg>`;

/** How big the drawing's own picture is: its shape, with the longer side at LONG_SIDE. */
export function pictureSize(svg) {
  const { shape } = measure(svg);
  return shape >= 1 ? { width: LONG_SIDE, height: Math.round(LONG_SIDE / shape) } : { width: Math.round(LONG_SIDE * shape), height: LONG_SIDE };
}

// A moving drawing's video: this long, this many frames a second, its
// longer side VIDEO_SIDE (H.264 wants even sides).
export const VIDEO = { seconds: 8, fps: 30 };
const VIDEO_SIDE = 720;

/** Where a drawing's video is kept in the bucket. */
export const shareVideoKey = (svgHash) => `share/video/v1/${svgHash}.mp4`;

/** The video's size: the drawing's shape, the longer side VIDEO_SIDE, both sides even. */
export function videoSize(svg) {
  const { shape } = measure(svg);
  const even = (n) => Math.max(2, 2 * Math.round(n / 2));
  return shape >= 1 ? { width: VIDEO_SIDE, height: even(VIDEO_SIDE / shape) } : { width: even(VIDEO_SIDE * shape), height: VIDEO_SIDE };
}

/** Where the drawing goes in the share picture: the frame's size, and the drawing's box in it. */
export function pictureLayout(svg) {
  const { width, height } = pictureSize(svg);
  return { width, height, x: 0, y: 0, w: width, h: height, card: false };
}

/** Where the drawing goes on the card: its own shape, centered on the site's black. */
export function cardLayout(svg) {
  const { width, height } = CARD;
  const { shape } = measure(svg);
  const h = Math.round(Math.min(height - 2 * MARGIN, (width - 2 * MARGIN) / shape));
  const w = Math.round(h * shape);
  return { width, height, x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), w, h, card: true };
}

/** The frame with the drawing's picture (href) on its paper, and the card's black behind it if it is the card. */
export function frameSvg({ width, height, x, y, w, h, card }, href) {
  return frame(width, height, `${card ? `<rect width="${width}" height="${height}" fill="${VOID}"/>\n` : ''}${placed(href, x, y, w, h)}`);
}

function base64(bytes) {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * The share picture as PNG bytes: the drawing drawn alone at its size in the
 * layout, then put in the frame. A drawing resvg can't draw is drawn by
 * Chrome (Browser Rendering) when `browser` (the BROWSER binding) is given.
 */
export async function sharePng(svg, layout, browser = null) {
  const sized = sizedSvg(svg, layout.w, layout.h);
  let drawing;
  if (browser && paintsWithCssVariables(svg)) {
    drawing = await chromePng(browser, sized, layout.w, layout.h).catch((error) => {
      console.error(`share picture: Chrome couldn't draw it (${error.message}); drawing it with resvg`);
      return null;
    });
  }
  if (!drawing) {
    try {
      drawing = await toPng(sized);
    } catch (error) {
      if (!browser) throw error;
      console.error(`share picture: resvg couldn't draw it (${error.message}); drawing it with Chrome`);
      drawing = await chromePng(browser, sized, layout.w, layout.h);
    }
  }
  return toPng(frameSvg(layout, `data:image/png;base64,${base64(drawing)}`));
}

/**
 * Whether a fill, stroke or colour comes from a CSS custom property
 * (fill="var(--c)"). resvg draws those black without an error, so Chrome
 * draws them instead. A var() used only in an animation is left to resvg,
 * which draws the still frame well.
 */
export function paintsWithCssVariables(svg) {
  return /(?:fill|stroke|stop-color|flood-color|color)\s*(?:=\s*["']|:)\s*var\(--/i.test(svg);
}

// The renderer is a few megabytes of WebAssembly and a font: loaded on the
// first picture asked for, not with every request. Under `node --test`
// nothing bundles those imports, so a test that draws hands them in
// (provideRenderer).
let renderer;

/** The renderer, ready-made: resvg's module (createResvg, initialized) and the DejaVu Sans bytes. */
export function provideRenderer({ Resvg, font }) {
  renderer = Promise.resolve({ Resvg, font });
}

async function loadRenderer() {
  const [wasm, font] = await Promise.all([import('@resvg/resvg-wasm/index_bg.wasm'), import('./fonts/DejaVuSans.ttf')]);
  // Its own instance (worker/vendor/resvg-wasm.js), so one can be dropped.
  const resvg = createResvg();
  await resvg.initWasm(wasm.default);
  return { Resvg: resvg.Resvg, font: new Uint8Array(font.default) };
}

/**
 * An SVG as PNG bytes, its text set in DejaVu Sans unless `fonts` (more TTF
 * bytes, worker/og.js) has the family it names. resvg 2.6.2 panics on some
 * drawings (a layer, such as an element with its own opacity, lying wholly
 * more than twice the canvas's size outside it), and a panic leaves the
 * instance unusable: freeing that drawing then fails as "recursive use of an
 * object", and after a few the leaked memory fails everything. So after any
 * failure the instance is dropped and the next picture gets a fresh one.
 */
export async function toPng(svg, fonts = []) {
  renderer ??= loadRenderer().catch((error) => {
    renderer = undefined;
    throw error;
  });
  const { Resvg, font } = await renderer;
  let png;
  try {
    const resvg = new Resvg(svg, {
      font: { fontBuffers: [...fonts, font], defaultFontFamily: 'DejaVu Sans', sansSerifFamily: 'DejaVu Sans', serifFamily: 'DejaVu Sans', monospaceFamily: 'DejaVu Sans' },
    });
    const image = resvg.render();
    png = image.asPng();
    image.free();
    resvg.free();
  } catch (error) {
    renderer = undefined;
    throw error;
  }
  return png;
}

/** The sized drawing drawn by Chrome, as an <img> on white, w by h. */
async function chromePng(binding, svg, w, h) {
  const { default: puppeteer } = await import('@cloudflare/puppeteer');
  const browser = await puppeteer.launch(binding);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    const src = `data:image/svg+xml;base64,${base64(encoder.encode(svg))}`;
    await page.setContent(`<body style="margin:0;background:#fff"><img src="${src}" width="${w}" height="${h}" style="display:block"></body>`);
    await page.waitForFunction(() => document.images[0].complete, { timeout: 60_000 });
    return new Uint8Array(await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: w, height: h } }));
  } finally {
    await browser.close();
  }
}
