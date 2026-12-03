// The check that SVG code draws the picture in a post. Needs Chrome, like
// `npm run assets`; skipped where there isn't one.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import * as fixtures from '../scripts/fixtures.mjs';
import { openMatcher } from '../scripts/match.mjs';

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = existsSync(CHROME) ? false : 'Chrome not found';

const drawing = (prompt, model) => fixtures.entries().find((e) => e.prompt === prompt && e.model === model).svg;
let browser, page, matcher;

/** `svg` as it might be posted: re-encoded, resized, maybe inside a wider screenshot. */
const posted = (svg, { width = 1200, quality = 0.8, pad = 0, bg = '#ffffff', wide = false } = {}) =>
  page
    .evaluate(
      async ({ svg, width, quality, pad, bg, wide }) => {
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        await image.decode();
        const margin = Math.round(width * pad);
        const canvas = document.createElement('canvas');
        canvas.height = width + 2 * margin;
        canvas.width = wide ? Math.round((canvas.height * 16) / 9) : canvas.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, (canvas.width - width) / 2, margin, width, width);
        return canvas.toDataURL('image/jpeg', quality);
      },
      { svg, width, quality, pad, bg, wide },
    )
    .then((url) => ({ type: 'image/jpeg', bytes: Buffer.from(url.split(',')[1], 'base64') }));

before(async () => {
  if (skip) return;
  browser = await chromium.launch({ executablePath: CHROME });
  page = await browser.newPage();
  matcher = await openMatcher();
});
after(async () => {
  await matcher?.close();
  await browser?.close();
});

test('the same drawing matches however it was posted', { skip }, async () => {
  const svg = drawing('sailboat', 'crab-pro');
  for (const how of [{}, { width: 500, quality: 0.55 }, { pad: 0.1 }, { pad: 0.06, wide: true, bg: '#000000' }]) {
    const result = await matcher.compare(svg, [await posted(svg, how)]);
    assert.ok(result.matches, `${JSON.stringify(how)}: ${JSON.stringify(result)}`);
  }
});

test('another model’s drawing of the same prompt does not match', { skip }, async () => {
  const result = await matcher.compare(drawing('sailboat', 'crab-pro'), [await posted(drawing('sailboat', 'lyra-mini'))]);
  assert.equal(result.matches, false);
});

test('one recoloured shape is enough to fail', { skip }, async () => {
  const svg = drawing('cactus', 'vela-2');
  // The cactus's body, in blue.
  const edited = svg.replace(/(width="72" height="210" rx="36" fill=")[^"]*(")/, '$1#2a6fdb$2');
  assert.notEqual(edited, svg);
  const result = await matcher.compare(edited, [await posted(svg)]);
  assert.equal(result.matches, false, JSON.stringify(result));
});

test('the best of several pictures in a post counts', { skip }, async () => {
  const svg = drawing('rocket', 'geminga');
  const result = await matcher.compare(svg, [await posted(drawing('balloon', 'geminga')), await posted(svg)]);
  assert.ok(result.matches);
});
