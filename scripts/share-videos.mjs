// Makes the video of every live drawing that moves and puts it in the bucket
// the site serves it from (worker/index.js getShareVideo), so the link
// preview of an animated drawing (Discord plays it in the embed) carries a
// short H.264 clip next to the still picture.
//
//   node scripts/share-videos.mjs --missing                 live animated drawings with no video yet
//   node scripts/share-videos.mjs --model <id>[,<id>...]    every animated drawing of those models
//   node scripts/share-videos.mjs --since <iso time>        animated drawings added since then
//   add --dry-run to make them into .cache/share-videos without uploading
//
// Why here: a Worker can't encode video. The drawing is opened by Chrome as
// its own page, its animations (SMIL and CSS) are stepped to each frame's
// time, not played in real time, so the clip is the same whatever the
// machine's speed; the frames are encoded by GStreamer's x264 (main
// profile, yuv420p, faststart, so it plays while it downloads and every
// player and Discord's proxy accepts it). A drawing whose frames never
// differ doesn't really move and gets no video. The Worker adds the video
// to a drawing's share page only when it is in the bucket and the drawing is
// animated (entries.animated).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { VIDEO, shareVideoKey, sizedSvg, videoSize } from '../worker/share.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BUCKET = 'vectorbench-x-media';
const OUT = join(ROOT, '.cache/share-videos');
const MAX_BYTES = 3 * 1024 * 1024; // well inside what Discord will embed
const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? null : args[at + 1];
};
const dryRun = args.includes('--dry-run');
const q = (text) => `'${String(text).replace(/'/g, "''")}'`;

const wrangler = (rest) => execFileSync('npx', ['wrangler', ...rest], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
const query = (sql) => JSON.parse(wrangler(['d1', 'execute', 'vectorbench', '--remote', '--json', '--command', sql]))[0].results;

let where = '1';
if (flag('model')) where = `model_id IN (${flag('model').split(',').map(q).join(', ')})`;
else if (flag('since')) where = `created_at >= ${q(flag('since'))}`;
else if (!args.includes('--missing')) {
  console.error('Give --missing, --model <id>[,<id>...] or --since <iso time>.');
  process.exit(1);
}
let rows = query(
  `SELECT MIN(id) AS id, prompt_id, model_id, svg_hash FROM entries WHERE status = 'live' AND animated = 1 AND svg_hash IS NOT NULL AND ${where} GROUP BY svg_hash ORDER BY model_id, prompt_id`,
);
if (flag('limit')) rows = rows.slice(0, Number(flag('limit')));
console.log(`${rows.length} live animated drawings.`);

mkdirSync(OUT, { recursive: true });
let browser;
const failed = [];
let made = 0;
let still = 0;

const remoteHas = (key) => {
  try {
    wrangler(['r2', 'object', 'get', `${BUCKET}/${key}`, '--remote', '--file', join(OUT, 'probe.tmp')]);
    return true;
  } catch {
    return false;
  }
};

/** Every frame of the drawing, as PNG files in dir; false if no two frames differ. */
async function frames(svg, { width, height }, dir) {
  browser ??= await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    await page.goto(`data:image/svg+xml;base64,${Buffer.from(sizedSvg(svg, width, height)).toString('base64')}`);
    const total = VIDEO.seconds * VIDEO.fps;
    const seen = new Set();
    for (let i = 0; i < total; i++) {
      const t = i / VIDEO.fps;
      await page.evaluate((seconds) => {
        const root = document.documentElement;
        root.pauseAnimations?.();
        root.setCurrentTime?.(seconds);
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = seconds * 1000;
        }
      }, t);
      const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
      seen.add(createHash('md5').update(png).digest('hex'));
      writeFileSync(join(dir, `${String(i).padStart(5, '0')}.png`), png);
    }
    return seen.size > 1;
  } finally {
    await page.close();
  }
}

/** The frames in dir encoded to file: H.264 main, yuv420p, moov first. Quantizer rises until it is small enough. */
function encode(dir, file) {
  for (const quantizer of [22, 26, 30, 34]) {
    execFileSync(
      'gst-launch-1.0',
      [
        '-q', 'multifilesrc', `location=${join(dir, '%05d.png')}`, `caps=image/png,framerate=${VIDEO.fps}/1`,
        '!', 'pngdec', '!', 'videoconvert', '!', 'video/x-raw,format=I420',
        '!', 'x264enc', 'pass=quant', `quantizer=${quantizer}`, 'speed-preset=slow', 'bframes=0', `key-int-max=${VIDEO.fps * 2}`,
        '!', 'video/x-h264,profile=main', '!', 'h264parse', '!', 'mp4mux', 'faststart=true', '!', 'filesink', `location=${file}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    if (statSync(file).size <= MAX_BYTES) return;
  }
  throw new Error(`still over ${MAX_BYTES} bytes at the coarsest quantizer`);
}

for (const row of rows) {
  const key = shareVideoKey(row.svg_hash);
  const label = `${row.model_id.padEnd(20)} ${row.prompt_id.padEnd(24)}`;
  const dir = join(OUT, row.svg_hash);
  try {
    if (args.includes('--missing') && !dryRun && remoteHas(key)) continue;
    const [{ svg }] = query(`SELECT svg FROM entries WHERE id = ${q(row.id)}`);
    mkdirSync(dir, { recursive: true });
    if (!(await frames(svg, videoSize(svg), dir))) {
      still++;
      console.log(`  ${label} doesn't visibly move; no video`);
      continue;
    }
    const file = join(OUT, `${row.svg_hash}.mp4`);
    encode(dir, file);
    if (!dryRun) wrangler(['r2', 'object', 'put', `${BUCKET}/${key}`, '--file', file, '--remote', '--content-type', 'video/mp4']);
    made++;
    console.log(`  ${label} ${(statSync(file).size / 1024).toFixed(0)} KB`);
  } catch (error) {
    failed.push(`${row.id}: ${error.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
await browser?.close();
rmSync(join(OUT, 'probe.tmp'), { force: true });
console.log(`Done: ${made} videos${dryRun ? ' made (not uploaded)' : ' uploaded'}, ${still} drawings that don't visibly move.`);
if (failed.length) {
  console.log(`Failed:\n  ${failed.join('\n  ')}`);
  process.exit(1);
}
