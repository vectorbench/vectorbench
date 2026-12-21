// Generates the brand rasters into public/ with headless Chrome:
//   favicon.ico (16/32/48), favicon-48.png, apple-touch-icon.png,
//   icon-192.png, icon-512.png, icon-maskable-512.png, og.png, og.jpg
//   (og.jpg is the link-preview picture, site.config.mjs; og.png is for X posts)
//   (all icons are brand/avatar.png, resized; public/favicon.svg is the same
//   avatar drawn by hand as a vector, and isn't written here. The two 512px
//   PNGs were then cut to a 256-color palette, which looks the same and
//   weighs half: redo that if they are generated again)
//   brand/x-banner.png (the X profile banner), brand/avatar.png (X and Discord)
//   worker/og-sky.jpg (the link-preview picture's sky with no wordmark: the
//   background the Worker writes a model's rank and rating on, worker/og.js)
//
// Run with `npm run assets` after changing src/brand.js or the scene.
// OG_TIME=<seconds> picks a different beam angle for og.png.

import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright-core';
import { markSvg } from '../src/brand.js';
import site from '../site.config.mjs';

const OUT = 'public';
const CACHE = '.cache/og';
const BRAND = 'brand'; // images for profiles elsewhere; not served by the site
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

await mkdir(OUT, { recursive: true });
await rm(CACHE, { recursive: true, force: true });
await mkdir(CACHE, { recursive: true });

// --- Icons -----------------------------------------------------------------

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

async function rasterize(svg, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `);
  await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
  const png = await page.screenshot({ omitBackground: true });
  await page.close();
  return png;
}

const avatarUri = `data:image/png;base64,${(await readFile(`${BRAND}/avatar.png`)).toString('base64')}`;

// The avatar, scaled to size. `scale` < 1 shrinks it onto a matching dark
// square so maskable/touch icons keep it inside the safe zone.
async function avatarIcon(size, scale = 1) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const inner = Math.round(size * scale);
  await page.setContent(
    `<html><body style="margin:0;background:#050813;display:grid;place-items:center;width:${size}px;height:${size}px">` +
      `<img src="${avatarUri}" width="${inner}" height="${inner}" style="display:block"></body></html>`,
  );
  await page.waitForFunction(() => document.images[0].complete);
  const png = await page.screenshot();
  await page.close();
  return png;
}

const icoSizes = [16, 32, 48];
const icoPngs = await Promise.all(icoSizes.map((size) => avatarIcon(size)));
await writeFile(`${OUT}/favicon.ico`, ico(icoSizes.map((size, i) => ({ size, png: icoPngs[i] }))));

// Google asks for a square favicon in a multiple of 48px.
await writeFile(`${OUT}/favicon-48.png`, await avatarIcon(48));
await writeFile(`${OUT}/icon-192.png`, await avatarIcon(192));
await writeFile(`${OUT}/icon-512.png`, await avatarIcon(512));
await writeFile(`${OUT}/apple-touch-icon.png`, await avatarIcon(180));
await writeFile(`${OUT}/icon-maskable-512.png`, await avatarIcon(512, 0.8));

// --- Open Graph image ------------------------------------------------------

await build({
  entryPoints: { og: 'src/og.js', site: 'src/styles.css' },
  outdir: CACHE,
  bundle: true,
  minify: true,
  format: 'esm',
  loader: { '.woff2': 'file' },
  logLevel: 'warning',
});

const { width, height } = site.og;
await writeFile(
  `${CACHE}/index.html`,
  `<!doctype html>
<html lang="en" class="js">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="site.css">
<style>
  body { width: ${width}px; height: ${height}px; min-height: 0; overflow: hidden; display: block; }
  body::before { background: radial-gradient(120% 95% at 0% 100%, rgb(0 0 0 / 0.85) 0%, rgb(0 0 0 / 0.4) 42%, transparent 70%); }
  .sky { position: absolute; }
  .card { position: absolute; z-index: 2; left: 76px; bottom: 70px; }
  .card .wordmark { font-size: 84px; font-weight: 260; letter-spacing: -0.035em; gap: 0.28em; }
  .card .wordmark svg { width: 1.05em; height: 1.05em; margin: 0 0 0 -0.12em; }
  .card p { margin: 14px 0 0; color: var(--dust); font-size: 26px; font-stretch: 112%; letter-spacing: 0.01em; }
</style>
</head>
<body>
<canvas class="sky"></canvas>
<div class="card">
  <div class="wordmark">${markSvg()}<span>${site.name}</span></div>
  <p>${new URL(site.url).host}</p>
</div>
<script type="module" src="og.js"></script>
</body>
</html>
`,
);

const server = await serve(CACHE);
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
page.on('pageerror', (error) => console.error('og page error:', error.message));
await page.goto(`http://127.0.0.1:${server.address().port}/?t=${process.env.OG_TIME ?? 13}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
await page.screenshot({ path: `${OUT}/og.png`, scale: 'css' });
await page.screenshot({ path: `${OUT}/og.jpg`, scale: 'css', type: 'jpeg', quality: 90 });

// The X profile banner: the same sky with no wordmark, since X puts the
// avatar over its lower left and the name under it.
const banner = { width: 1500, height: 500 };
await writeFile(
  `${CACHE}/banner.html`,
  (await readFile(`${CACHE}/index.html`, 'utf8'))
    .replace(`width: ${width}px; height: ${height}px;`, `width: ${banner.width}px; height: ${banner.height}px;`)
    .replace(/<div class="card">[\s\S]*?<\/p>\n<\/div>\n/, ''),
);
const bannerPage = await browser.newPage({ viewport: banner, deviceScaleFactor: 2 });
bannerPage.on('pageerror', (error) => console.error('banner page error:', error.message));
await bannerPage.goto(`http://127.0.0.1:${server.address().port}/banner.html?t=${process.env.OG_TIME ?? 13}`);
await bannerPage.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
await mkdir(BRAND, { recursive: true });
await bannerPage.screenshot({ path: `${BRAND}/x-banner.png`, scale: 'css' });

// The sky the Worker writes the standings on (worker/og.js): the link-preview
// picture with no wordmark, the same size.
const skyPage = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
skyPage.on('pageerror', (error) => console.error('sky page error:', error.message));
await writeFile(`${CACHE}/sky.html`, (await readFile(`${CACHE}/index.html`, 'utf8')).replace(/<div class="card">[\s\S]*?<\/p>\n<\/div>\n/, ''));
await skyPage.goto(`http://127.0.0.1:${server.address().port}/sky.html?t=${process.env.OG_TIME ?? 13}`);
await skyPage.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
await skyPage.screenshot({ path: 'worker/og-sky.jpg', scale: 'css', type: 'jpeg', quality: 82 });

// The profile picture on X and Discord, which crop it to a circle: the same
// scene seen close up, at the moment the beams lie at the mark's angle.
const avatar = { width: 720, height: 720 };
await writeFile(
  `${CACHE}/avatar.html`,
  (await readFile(`${CACHE}/banner.html`, 'utf8'))
    .replace(`width: ${banner.width}px; height: ${banner.height}px;`, `width: ${avatar.width}px; height: ${avatar.height}px;`)
    .replace(/body::before \{[^\n]*\}/, 'body::before { display: none; }'),
);
const avatarPage = await browser.newPage({ viewport: avatar, deviceScaleFactor: 2 });
avatarPage.on('pageerror', (error) => console.error('avatar page error:', error.message));
await avatarPage.goto(`http://127.0.0.1:${server.address().port}/avatar.html?t=12&anchor=0,0&distance=5`);
await avatarPage.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
await avatarPage.screenshot({ path: `${BRAND}/avatar.png`, scale: 'css' });

await browser.close();
server.close();
console.log(`wrote ${OUT}/: favicon.ico favicon-48.png apple-touch-icon.png icon-192.png icon-512.png icon-maskable-512.png og.png og.jpg`);
console.log(`wrote ${BRAND}/x-banner.png avatar.png`);
console.log('wrote worker/og-sky.jpg');

// --- Helpers ---------------------------------------------------------------

// ICO container holding PNG images (supported by every current browser).
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

function serve(root) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const path = new URL(req.url, 'http://x').pathname;
      try {
        const body = await readFile(join(root, path === '/' ? 'index.html' : path));
        res.writeHead(200, { 'content-type': types[extname(path)] || 'text/html' }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
