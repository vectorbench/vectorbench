// Draws the share pictures of live drawings on this machine and puts them in
// the bucket the site serves them from (worker/index.js sharePicture), so a
// link preview never waits on the Worker's renderer.
//
//   node scripts/share-pictures.mjs --model <id>[,<id>...]   every live drawing of those models
//   node scripts/share-pictures.mjs --since <iso time>       live drawings added since then
//   add --dry-run to draw them into .cache/share-pictures without uploading
//
// Why: the Worker draws a picture the first time it is asked for, with
// resvg. Some detailed drawings take it 5-20 s (longer than Discord or X wait,
// and sometimes past the Worker's CPU limit), and resvg 2.6.2 panics on a few
// ("unreachable"), which then fails as "recursive use of an object". Here
// there is no time limit, and a drawing resvg can't draw is drawn by Chrome
// instead. The frame around the drawing is the Worker's own (frameSvg).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg, initWasm } from '@resvg/resvg-wasm';
import { chromium } from 'playwright-core';
import { cardLayout, frameSvg, pictureLayout, sizedSvg } from '../worker/share.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BUCKET = 'vectorbench-x-media';
const OUT = join(ROOT, '.cache/share-pictures');
const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? null : args[at + 1];
};
const dryRun = args.includes('--dry-run');
const q = (text) => `'${String(text).replace(/'/g, "''")}'`;

const wrangler = (rest, options = {}) =>
  execFileSync('npx', ['wrangler', ...rest], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'], ...options });
const query = (sql) => JSON.parse(wrangler(['d1', 'execute', 'vectorbench', '--remote', '--json', '--command', sql]))[0].results;

let where;
if (flag('model')) where = `model_id IN (${flag('model').split(',').map(q).join(', ')})`;
else if (flag('since')) where = `created_at >= ${q(flag('since'))}`;
else {
  console.error('Give --model <id>[,<id>...] or --since <iso time>.');
  process.exit(1);
}
const rows = query(`SELECT id, prompt_id, model_id, svg_hash FROM entries WHERE status = 'live' AND ${where} ORDER BY model_id, prompt_id`);
console.log(`${rows.length} live drawings.`);

await initWasm(readFileSync(join(ROOT, 'node_modules/@resvg/resvg-wasm/index_bg.wasm')));
const font = new Uint8Array(readFileSync(join(ROOT, 'worker/fonts/DejaVuSans.ttf')));
const fonts = { fontBuffers: [font], defaultFontFamily: 'DejaVu Sans', sansSerifFamily: 'DejaVu Sans', serifFamily: 'DejaVu Sans', monospaceFamily: 'DejaVu Sans' };

function resvgPng(svg) {
  const resvg = new Resvg(svg, { font: fonts });
  const image = resvg.render();
  const png = image.asPng();
  image.free();
  resvg.free();
  return png;
}

let browser;
async function chromePng(svg, w, h) {
  browser ??= await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  try {
    const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    await page.setContent(`<body style="margin:0;background:#fff"><img src="${src}" width="${w}" height="${h}" style="display:block"></body>`);
    await page.waitForFunction(() => document.images[0].complete, null, { timeout: 60_000 });
    return await page.screenshot({ clip: { x: 0, y: 0, width: w, height: h } });
  } finally {
    await page.close();
  }
}

mkdirSync(OUT, { recursive: true });
const failed = [];
let byChrome = 0;
for (const row of rows) {
  // The drawing's code, exactly as the site keeps it.
  const [{ svg }] = query(`SELECT svg FROM entries WHERE id = ${q(row.id)}`);
  if (createHash('sha256').update(svg).digest('hex') !== row.svg_hash) console.log(`  note: ${row.id}'s svg_hash isn't the hash of its code; using the stored hash for the key`);
  for (const card of [false, true]) {
    const layout = card ? cardLayout(svg) : pictureLayout(svg);
    let drawing;
    let how = 'resvg';
    try {
      drawing = resvgPng(sizedSvg(svg, layout.w, layout.h));
    } catch {
      how = 'chrome';
      drawing = await chromePng(sizedSvg(svg, layout.w, layout.h), layout.w, layout.h).catch((error) => (failed.push(`${row.id}: ${error.message}`), null));
      if (!drawing) continue;
      byChrome++;
    }
    const png = resvgPng(frameSvg(layout, `data:image/png;base64,${Buffer.from(drawing).toString('base64')}`));
    const key = `share/${card ? 'v1' : 'own-v2'}/${row.svg_hash}.png`;
    const file = join(OUT, key.replaceAll('/', '_'));
    writeFileSync(file, png);
    if (!dryRun) wrangler(['r2', 'object', 'put', `${BUCKET}/${key}`, '--file', file, '--remote', '--content-type', 'image/png']);
    console.log(`  ${row.model_id.padEnd(20)} ${row.prompt_id.padEnd(24)} ${card ? 'card' : 'own '} ${how}`);
  }
}
await browser?.close();
console.log(`Done: ${rows.length * 2 - failed.length} pictures${dryRun ? ' drawn (not uploaded)' : ' uploaded'}, ${byChrome} drawn by Chrome.`);
if (failed.length) {
  console.log(`Failed:\n  ${failed.join('\n  ')}`);
  process.exit(1);
}
