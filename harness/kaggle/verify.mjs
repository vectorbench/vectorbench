// The verifier of a VectorBench task in Harbor format (harness/kaggle/): does
// the model's /work/drawing.svg pass the site's own check, and does it render?
// Passing is all it decides. How good a drawing is, is left to blind votes.
//
// Inside the task's container (the sandbox image, tests/ copied to /tests):
//   node /tests/verify.mjs [/work/drawing.svg] [/logs/verifier]
// writes into the second folder:
//   reward.txt     1 if the drawing passes, 0 if not (Harbor reads this)
//   verdict.json   why, with the size and whether it is square or animated
//   drawing.svg    the SVG as the site would store it (the check's output)
//   drawing.png    the first moment of it, drawn by Chromium as voters see it
//
// `judge` is the part with no browser in it, so it can be tested on any
// machine with the site's check (worker/svg.js) passed in.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where the sandbox image keeps the site's check (harness/Dockerfile). */
const SITE_CHECK = '/opt/vb/svg.js';
const RENDER_SIZE = 512;

/** The square viewBox the request asks for, or false. Not a reason to fail: the site accepts any shape. */
export function isSquare(svg) {
  const root = svg.slice(0, svg.indexOf('>') + 1);
  const box = root.match(/\sviewBox\s*=\s*["']([^"']+)["']/i);
  if (!box) return false;
  const values = box[1].trim().split(/[\s,]+/).map(Number);
  return values.length === 4 && values[2] > 0 && Math.abs(values[2] - values[3]) < 1e-6;
}

/** Whether it moves: SMIL elements or CSS animation. */
export const isAnimated = (svg) => /<(animate|animateTransform|animateMotion|set)\b/.test(svg) || /@keyframes|animation\s*:/i.test(svg);

/**
 * The verdict without a browser: is there a drawing, and would the site take
 * it? `cleanSvg` is worker/svg.js's, which throws with a reason a person can read.
 */
export function judge(text, { cleanSvg }) {
  if (text === null || text === undefined) return { passed: false, reason: 'There is no /work/drawing.svg.' };
  let cleaned;
  try {
    cleaned = cleanSvg(text);
  } catch (error) {
    return { passed: false, reason: `The site's check refused it: ${error.message}` };
  }
  return {
    passed: true,
    reason: 'It passes the site\'s check.',
    svg: cleaned.svg,
    kb: Math.ceil(cleaned.bytes / 1024),
    square: isSquare(cleaned.svg),
    animated: isAnimated(cleaned.svg),
  };
}

/** Draws the SVG with the sandbox's own `render` (Chromium, an <img> tag on a white frame), and says whether anything is there. */
function rendered(svgPath, pngPath) {
  const render = spawnSync('render', [svgPath, pngPath, String(RENDER_SIZE)], { encoding: 'utf8', timeout: 120_000 });
  if (render.status !== 0 || !existsSync(pngPath)) {
    return { ok: false, reason: `It didn't render: ${(render.stderr || render.stdout || render.error?.message || '').trim().slice(0, 300)}` };
  }
  // A blank picture (every pixel the same) is no drawing.
  const look = spawnSync('python3', ['-c', 'import sys; from PIL import Image; lo, hi = zip(*Image.open(sys.argv[1]).convert("RGB").getextrema()); print(max(h - l for l, h in zip(lo, hi)))', pngPath], { encoding: 'utf8', timeout: 60_000 });
  if (look.status !== 0) return { ok: false, reason: `Its picture couldn't be read: ${look.stderr.trim().slice(0, 300)}` };
  if (Number(look.stdout.trim()) === 0) return { ok: false, reason: 'It renders as a blank square.' };
  return { ok: true };
}

async function main() {
  const [entry = '/work/drawing.svg', out = '/logs/verifier'] = process.argv.slice(2);
  mkdirSync(out, { recursive: true });
  const { cleanSvg } = await import(pathToFileURL(SITE_CHECK).href);
  const text = existsSync(entry) ? readFileSync(entry, 'utf8') : null;
  const verdict = judge(text, { cleanSvg });
  if (verdict.passed) {
    const svgPath = join(out, 'drawing.svg');
    writeFileSync(svgPath, verdict.svg);
    const picture = rendered(svgPath, join(out, 'drawing.png'));
    if (!picture.ok) Object.assign(verdict, { passed: false, reason: picture.reason });
  }
  delete verdict.svg;
  writeFileSync(join(out, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`);
  writeFileSync(join(out, 'reward.txt'), verdict.passed ? '1\n' : '0\n');
  console.log(`${verdict.passed ? 'PASS' : 'FAIL'}: ${verdict.reason}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
