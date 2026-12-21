// The leaderboard's and each model's link-preview picture (worker/og.js),
// drawn by the real renderer: resvg's WebAssembly and the fonts handed in,
// since nothing bundles them under node.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { cardSvg, fitName, fontMetrics, provideCardAssets } from '../worker/og.js';
import { cardOf, cardPath } from '../worker/seo.js';
import { provideRenderer } from '../worker/share.js';
import { createResvg } from '../worker/vendor/resvg-wasm.js';

const SITE = 'https://vectorbench.ai';
const file = (path) => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)));
const files = {
  display: file('worker/fonts/ArchivoDisplay.ttf'),
  text: file('worker/fonts/ArchivoText.ttf'),
  strong: file('worker/fonts/ArchivoStrong.ttf'),
  sky: file('worker/og-sky.jpg'),
};
const widths = { display: fontMetrics(files.display), text: fontMetrics(files.text), strong: fontMetrics(files.strong) };
const sky = 'data:image/jpeg;base64,AA';

const resvg = createResvg();
await resvg.initWasm(await WebAssembly.compile(file('node_modules/@resvg/resvg-wasm/index_bg.wasm')));
provideRenderer({ Resvg: resvg.Resvg, font: file('worker/fonts/DejaVuSans.ttf') });
provideCardAssets(files);

const model = (over = {}) => ({ kind: 'model', id: 'alpha', name: 'Alpha 1', provider: 'A Lab', prerelease: false, rank: 1, of: 3, rating: 1234, ...over });

test('a face’s advance widths come from its own tables', () => {
  // As fontTools reads ArchivoDisplay.ttf: A 868, i 226, M 1056 in 1000 units.
  assert.equal(widths.display.get(0x41), 0.868);
  assert.equal(widths.display.get(0x69), 0.226);
  assert.equal(widths.display.get(0x4d), 1.056);
  for (let c = 0x20; c < 0x7f; c++) assert.ok(widths.text.has(c), String.fromCharCode(c));
  assert.equal(widths.display.has(0x4e00), false);
});

test('a name is set as large as fits, on two lines if it must, and cut short only past that', () => {
  assert.deepEqual(fitName(widths.display, 'Alpha 1'), { size: 96, lines: ['Alpha 1'] });

  const long = fitName(widths.display, 'Gemini 3.5 Pro Deep Think Preview (max)');
  assert.equal(long.lines.length, 2);
  assert.equal(long.lines.join(' '), 'Gemini 3.5 Pro Deep Think Preview (max)');
  assert.ok(long.size >= 44 && long.size <= 72);

  const absurd = fitName(widths.display, `${'Very '.repeat(30)}Long`);
  assert.equal(absurd.size, 44);
  for (const line of absurd.lines) assert.ok(line.endsWith('…'), line);

  const word = fitName(widths.display, 'X'.repeat(80));
  assert.deepEqual(word.lines.length, 1);
  assert.ok(word.lines[0].endsWith('…'));
});

test('a card shows names and figures, never a drawing', () => {
  const svg = cardSvg(model({ name: 'A <b> & "c"', rank: 2, of: 14 }), { sky, widths });
  // The sky is the one picture on it.
  assert.deepEqual([...svg.matchAll(/<image href="([^"]*)"/g)].map((m) => m[1]), [sky]);
  assert.ok(svg.includes('A &#60;b&#62; &#38; &#34;c&#34;'));
  assert.equal(svg.includes('<b>'), false);
  assert.match(svg, />2<tspan[^>]*>of 14<\/tspan>/);
  assert.ok(svg.includes('>1,234<'));
  assert.ok(svg.includes('>A Lab<'));

  const unranked = cardSvg(model({ rank: null, prerelease: true, provider: null }), { sky, widths });
  assert.ok(unranked.includes('>Not ranked yet<'));
  assert.ok(unranked.includes('>Stealth test model<'));

  const board = cardSvg({ kind: 'leaderboard', leaders: [{ name: 'Alpha 1', provider: 'A Lab' }, { name: 'Bravo 1', provider: 'B Lab' }], rating: 1250, of: 12 }, { sky, widths });
  assert.ok(board.includes('>JOINT NO. 1 ON THE AI SVG LEADERBOARD<'));
  assert.ok(board.includes('>Alpha 1 and Bravo 1<'));
  assert.ok(board.includes('>MODELS RANKED<'));
  assert.ok(board.includes('>12<'));
});

test('a card’s address changes with what it shows, and only then', () => {
  const standing = (over = {}) => ({ id: 'alpha', name: 'Alpha 1', provider: 'A Lab', prerelease: false, provisional: false, rank: 1, rating: 1234.2, votes: 130, ...over });
  const data = (alpha, others = [standing({ id: 'bravo', name: 'Bravo 1', rank: 2, rating: 1100 })]) => ({ models: [alpha, ...others] });
  const path = (alpha, others) => {
    const d = data(alpha, others);
    return cardPath(cardOf(d, d.models[0]));
  };
  const first = path(standing());
  assert.match(first, /^\/api\/og\/models\/alpha\.png\?v=[0-9a-z]+$/);
  assert.equal(path(standing({ rating: 1233.6, votes: 131 })), first); // the same rounded rating
  assert.notEqual(path(standing({ rating: 1236 })), first);
  assert.notEqual(path(standing({ rank: 2 })), first);
  assert.notEqual(path(standing(), [standing({ id: 'bravo', rank: 2 }), standing({ id: 'charlie', rank: 3 })]), first); // one more ranked

  const board = (alpha) => cardPath(cardOf(data(alpha)));
  assert.match(board(standing()), /^\/api\/og\/leaderboard\.png\?v=/);
  assert.notEqual(board(standing({ rating: 1240 })), board(standing()));
  // Nobody ranked yet: no card for the leaderboard.
  assert.equal(cardOf({ models: [standing({ provisional: true, rank: null })] }), null);
});

/* The route ------------------------------------------------------------- */

let copies = 0;

async function site({ open = true } = {}) {
  const { default: worker } = await import(`../worker/index.js?og=${++copies}`);
  const DB = openLocalD1();
  const at = new Date().toISOString();
  const run = (sql, ...params) => DB.sqlite.prepare(sql).run(...params);
  for (const id of ['alpha', 'bravo', 'charlie', 'echo']) run(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, ?, ?)`, id, `${id} <1>`, 'Lab', at);
  let total = 0;
  for (const [a, b, winsA, winsB, ties] of [
    ['alpha', 'bravo', 40, 15, 5],
    ['alpha', 'charlie', 45, 10, 5],
    ['bravo', 'charlie', 35, 20, 5],
  ]) {
    run(`INSERT INTO pair_counts (model_a, model_b, wins_a, wins_b, ties) VALUES (?, ?, ?, ?, ?)`, a, b, winsA, winsB, ties);
    total += winsA + winsB + ties;
  }
  run(`UPDATE meta SET value = ? WHERE key = 'votes_total'`, String(total));
  const env = { DB, ASSETS: { fetch: async () => new Response('a static page') }, ...(open ? { LEADERBOARD_OPEN: '1' } : {}) };
  return async (path) => {
    const background = [];
    const response = await worker.fetch(new Request(SITE + path), env, { waitUntil: (job) => background.push(job) });
    await Promise.all(background);
    return { status: response.status, headers: response.headers, body: new Uint8Array(await response.arrayBuffer()) };
  };
}

/** A PNG's width and height, from its IHDR. */
function pngSize(bytes) {
  assert.equal(String.fromCharCode(...bytes.subarray(1, 4)), 'PNG');
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

test('a model’s card and the leaderboard’s are 1200×630 PNGs, kept a few minutes under their version', async (t) => {
  const kept = new Map();
  const previous = globalThis.caches;
  globalThis.caches = {
    default: {
      // As Cloudflare's does: a hit comes back with the zone's browser TTL.
      match: async (request) => {
        const copy = kept.get(request.url)?.clone();
        if (copy) return new Response(copy.body, { headers: { ...Object.fromEntries(copy.headers), 'cache-control': 'public, max-age=14400' } });
      },
      put: async (request, response) => void kept.set(request.url, response),
    },
  };
  t.after(() => (globalThis.caches = previous));

  const get = await site();
  for (const path of ['/api/og/models/alpha.png', '/api/og/leaderboard.png']) {
    const picture = await get(path);
    assert.equal(picture.status, 200, path);
    assert.equal(picture.headers.get('Content-Type'), 'image/png');
    assert.equal(picture.headers.get('Cache-Control'), 'public, max-age=300');
    assert.deepEqual(pngSize(picture.body), { width: 1200, height: 630 });
  }
  // Kept under the address the pages give, version and all.
  const keys = [...kept.keys()];
  assert.equal(keys.length, 2);
  assert.match(keys[0], /^https:\/\/vectorbench\.ai\/api\/og\/models\/alpha\.png\?v=[0-9a-z]+$/);
  assert.match(keys[1], /^https:\/\/vectorbench\.ai\/api\/og\/leaderboard\.png\?v=[0-9a-z]+$/);

  // The next fetch, whatever its query, is the kept card.
  const again = await get('/api/og/models/alpha.png?v=anything');
  assert.equal(again.status, 200);
  assert.equal(again.headers.get('Cache-Control'), 'public, max-age=300');
  assert.equal(again.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(pngSize(again.body), { width: 1200, height: 630 });
  assert.equal(kept.size, 2);

  // A model with no votes, an unknown one, and an address that isn't a card.
  assert.equal((await get('/api/og/models/echo.png')).status, 404);
  assert.equal((await get('/api/og/models/nobody.png')).status, 404);
  assert.equal((await get('/api/og/models/alpha.jpg')).status, 404);
});

test('before the leaderboard opens there is no card', async () => {
  const get = await site({ open: false });
  assert.equal((await get('/api/og/models/alpha.png')).status, 404);
  assert.equal((await get('/api/og/leaderboard.png')).status, 404);
});
