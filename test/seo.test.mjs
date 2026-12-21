// What crawlers that run no scripts are given: worker/seo.js, through
// worker/index.js, against a database built from the real migrations
// (scripts/local-d1.mjs) and fixture pages that follow the built markup.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { MIN_VOTES_TO_RANK, winProbability } from '../worker/rating.js';

const SITE = 'https://vectorbench.ai';

const head = (title, description, extra = '') => `<!doctype html>
<html lang="en" class="no-js">
  <head>
    <meta charset="utf-8">
    <title>${title}</title>
    <meta name="description" content="${description}">${extra}
    <meta property="og:title" content="${title}">
    <meta property="og:description" content="${description}">
    <meta property="og:image" content="https://vectorbench.ai/og.jpg">
    <meta property="og:image:alt" content="VectorBench: a pulsar">
  </head>`;

const TABLE = `<table class="standings" id="standings" hidden>
        <thead><tr><th class="col-rank" scope="col">Rank</th></tr></thead>
        <tbody id="ranked"></tbody>
        <tbody id="unranked" hidden></tbody>
      </table>`;

const PAGES = {
  '/': `${head('VectorBench', 'Two AI models draw the same prompt as SVG.')}
  <body>
    <section class="favorites" id="favorites" aria-labelledby="favorites-title" data-no-orbit hidden>
      ${TABLE}
    </section>
  </body>
</html>`,
  '/leaderboard': `${head('AI SVG generation leaderboard | VectorBench', 'The static description.', '\n    <link rel="canonical" href="https://vectorbench.ai/leaderboard">')}
  <body>
    <main>
      ${TABLE}
      <p class="board-note" id="board-note" hidden>
        A model’s rank. <a href="/method">How the ranking works</a>
      </p>
    </main>
  </body>
</html>`,
  '/templates/model': `${head('Model | VectorBench', 'A model on VectorBench.', '\n    <meta name="robots" content="noindex">')}
  <body>
    <main>
      <h1 id="model-name">Model</h1>
      <p class="page-lede" id="model-lede"></p>
      <dl class="model-facts" id="model-facts"></dl>
      <table>
        <thead><tr><th>Against</th><th>Votes</th><th>Won</th><th>Lost</th><th>Even</th><th>Win rate</th><th>Expected</th></tr></thead>
        <tbody id="rivals-rows"></tbody>
      </table>
    </main>
  </body>
</html>`,
  '/sitemap.xml': `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://vectorbench.ai/</loc>\n  </url>\n</urlset>\n`,
};

const NOT_FOUND = 'the 404 page';

// Votes per pair: [a, b, a's wins, b's wins, ties], ids in order as the Worker stores them.
const PAIRS = [
  ['alpha', 'bravo', 40, 15, 5],
  ['alpha', 'charlie', 45, 10, 5],
  ['alpha', 'delta', 5, 3, 2],
  ['bravo', 'charlie', 35, 20, 5],
];

let copies = 0;

/**
 * A Worker over its own database: four models with votes (delta has too few
 * to be ranked), echo with none, and a leaderboard that is open unless
 * `open` is false.
 */
// What the asset server answers for a page's other spellings (html_handling auto-trailing-slash).
const MOVED = { '/faq/': '/faq', '/faq.html': '/faq', '/index.html': '/', '/leaderboard/': '/leaderboard' };

async function site({ open = true, pairs = PAIRS, pages = PAGES, names = {}, vars = {} } = {}) {
  const { default: worker } = await import(`../worker/index.js?seo=${++copies}`);
  const DB = openLocalD1();
  const at = new Date().toISOString();
  const run = (sql, ...params) => DB.sqlite.prepare(sql).run(...params);
  for (const id of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) {
    run(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, ?, ?)`, id, names[id] ?? `${id[0].toUpperCase()}${id.slice(1)} 1`, `${id[0].toUpperCase()} Lab`, at);
  }
  run(`INSERT INTO prompts (id, text, created_at) VALUES ('fox', 'A fox', ?)`, at);
  run(
    `INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, effort, created_at) VALUES ('fox-alpha', 'fox', 'alpha', '<svg/>', 'h', 'live', 'house', 'max', ?)`,
    at,
  );
  let total = 0;
  for (const [a, b, winsA, winsB, ties] of pairs) {
    run(`INSERT INTO pair_counts (model_a, model_b, wins_a, wins_b, ties) VALUES (?, ?, ?, ?, ?)`, a, b, winsA, winsB, ties);
    total += winsA + winsB + ties;
  }
  run(`UPDATE meta SET value = ? WHERE key = 'votes_total'`, String(total));

  const asked = [];
  const env = {
    DB,
    ASSETS: {
      async fetch(request) {
        asked.push(request);
        const { pathname, search } = new URL(request.url);
        if (pathname in MOVED) return new Response(null, { status: 307, headers: { Location: MOVED[pathname] + search } });
        if (!(pathname in pages)) return new Response(NOT_FOUND, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        const type = pathname.endsWith('.xml') ? 'application/xml' : 'text/html; charset=utf-8';
        return new Response(pages[pathname], {
          headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=0, must-revalidate', ETag: '"file"', 'Content-Security-Policy': "default-src 'self'" },
        });
      },
    },
    ...(open ? { LEADERBOARD_OPEN: '1' } : {}),
    ...vars,
  };

  async function get(path, { method = 'GET', headers = {} } = {}) {
    const background = [];
    const response = await worker.fetch(new Request(SITE + path, { method, headers }), env, { waitUntil: (job) => background.push(job) });
    await Promise.all(background);
    return { status: response.status, headers: response.headers, text: await response.text() };
  }

  const ratings = () => new Map(DB.sqlite.prepare(`SELECT * FROM ratings`).all().map((r) => [r.model_id, r]));
  return { get, env, DB, run, asked, ratings, total };
}

const count = (n) => Number(n).toLocaleString('en-US');
const inside = (html, id) => html.match(new RegExp(`<(\\w+)[^>]*id="${id}"[^>]*>([\\s\\S]*?)</\\1>`))?.[2];
const structured = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const graph = (html, type) => structured(html).flatMap((data) => data['@graph'] ?? [data]).find((node) => node['@type'] === type);
const meta = (html, attribute, name) => html.match(new RegExp(`<meta ${attribute}="${name}" content="([^"]*)">`))?.[1];

test('the leaderboard page carries the standings in its HTML', async () => {
  const { get, ratings, asked } = await site();
  const page = await get('/leaderboard', { headers: { 'If-None-Match': '"file"' } });
  assert.equal(page.status, 200);

  assert.match(page.text, /<table class="standings" id="standings" data-prerendered>/);
  assert.match(page.text, /<p class="board-note" id="board-note" data-prerendered>/);
  assert.match(page.text, /<tbody id="unranked">/);

  const r = ratings();
  const alpha = r.get('alpha');
  const up = Math.round(alpha.high - alpha.rating);
  const down = Math.round(alpha.rating - alpha.low);
  const range = up === down ? `±${up}` : `+${up} −${down}`;
  const ranked = inside(page.text, 'ranked');
  assert.ok(
    ranked.startsWith(
      `<tr><td class="col-rank"><span class="rank">1</span></td>` +
        `<th class="col-model" scope="row"><a class="model-name" href="/models/alpha">Alpha 1</a><span class="model-provider">A Lab</span></th>` +
        `<td class="col-rating"><span class="rating">${count(Math.round(alpha.rating))}</span><span class="rating-range">${range}</span></td>` +
        `<td class="col-span"></td><td class="col-votes">130</td><td class="col-rate">74%</td></tr>`,
    ),
    ranked,
  );
  // Best first, and only the models with enough votes.
  assert.deepEqual([...ranked.matchAll(/href="\/models\/(\w+)"/g)].map((m) => m[1]), ['alpha', 'bravo', 'charlie']);
  assert.equal(inside(page.text, 'ranked').includes('style='), false);

  const unranked = inside(page.text, 'unranked');
  assert.ok(
    unranked.startsWith(
      `<tr class="divider"><th colspan="6" scope="rowgroup">Not ranked yet: fewer than ${MIN_VOTES_TO_RANK} votes</th></tr>` +
        `<tr class="is-provisional"><td class="col-rank"><span class="visually-hidden">Not ranked</span></td>` +
        `<th class="col-model" scope="row"><a class="model-name" href="/models/delta">Delta 1</a>`,
    ),
    unranked,
  );
  // Echo has no votes: nothing to show.
  assert.equal(page.text.includes('Echo 1'), false);

  // The file was asked for plainly, and its ETag isn't passed off as this page's.
  const request = asked.at(-1);
  assert.equal(request.method, 'GET');
  assert.equal(request.headers.get('If-None-Match'), null);
  assert.equal(page.headers.get('ETag'), null);
  assert.equal(page.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  assert.equal(page.headers.get('Content-Security-Policy'), "default-src 'self'");
  assert.match(page.headers.get('Content-Type'), /^text\/html/);
});

test('the leaderboard’s description names the leader, and its structured data is valid', async () => {
  const { get, total } = await site();
  const { text } = await get('/leaderboard');
  const line = `Alpha 1 leads 3 AI models on VectorBench’s blind AI SVG leaderboard, from ${total} votes, with 95% intervals, updated live.`;
  assert.equal(meta(text, 'name', 'description'), line);
  assert.equal(meta(text, 'property', 'og:description'), line);

  const dataset = graph(text, 'Dataset');
  assert.equal(dataset.name, 'VectorBench AI SVG generation leaderboard');
  assert.ok(dataset.description.length >= 50);
  assert.equal(dataset.url, `${SITE}/leaderboard`);
  assert.deepEqual(dataset.creator, { '@type': 'Organization', name: 'VectorBench', url: `${SITE}/` });
  assert.equal(dataset.isAccessibleForFree, true);
  assert.equal(dataset.license, 'https://creativecommons.org/licenses/by/4.0/');
  assert.ok(!Number.isNaN(Date.parse(dataset.dateModified)));
  assert.match(dataset.measurementTechnique, /Bradley-Terry/);
  assert.ok(dataset.variableMeasured.length);
  assert.deepEqual(dataset.distribution, { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${SITE}/api/leaderboard` });

  const items = graph(text, 'ItemList').itemListElement;
  assert.deepEqual(
    items.map((item) => [item.position, item.name, item.url]),
    [
      [1, 'Alpha 1', `${SITE}/models/alpha`],
      [2, 'Bravo 1', `${SITE}/models/bravo`],
      [3, 'Charlie 1', `${SITE}/models/charlie`],
      [4, 'Delta 1', `${SITE}/models/delta`],
    ],
  );
  // The structured data sits in the head.
  assert.ok(text.indexOf('application/ld+json') < text.indexOf('</head>'));
});

test('the leaderboard’s and a model’s link-preview picture is its own card, the same for X', async () => {
  const { get, ratings } = await site();
  const board = await get('/leaderboard');
  const r = ratings();
  const image = meta(board.text, 'property', 'og:image');
  assert.match(image, /^https:\/\/vectorbench\.ai\/api\/og\/leaderboard\.png\?v=[0-9a-z]+$/);
  assert.equal(meta(board.text, 'name', 'twitter:image'), image);
  assert.equal(
    meta(board.text, 'property', 'og:image:alt'),
    `Alpha 1 leads 3 AI models on VectorBench’s blind AI SVG leaderboard, rated ${count(Math.round(r.get('alpha').rating))}`,
  );
  // One of each: the site-wide picture is replaced, not joined.
  assert.equal(board.text.match(/property="og:image"/g).length, 1);
  assert.equal(board.text.includes('/og.jpg'), false);

  const alpha = await get('/models/alpha');
  const card = meta(alpha.text, 'property', 'og:image');
  assert.match(card, /^https:\/\/vectorbench\.ai\/api\/og\/models\/alpha\.png\?v=[0-9a-z]+$/);
  assert.equal(meta(alpha.text, 'name', 'twitter:image'), card);
  assert.equal(meta(alpha.text, 'property', 'og:image:alt'), `Alpha 1 is rank 1 of 3 on VectorBench’s blind AI SVG leaderboard, rated ${count(Math.round(r.get('alpha').rating))}`);

  const delta = await get('/models/delta');
  assert.match(meta(delta.text, 'property', 'og:image'), /\/api\/og\/models\/delta\.png\?v=/);
  assert.equal(meta(delta.text, 'property', 'og:image:alt'), `Delta 1 on VectorBench’s blind AI SVG leaderboard: rated ${count(Math.round(r.get('delta').rating))}, not ranked yet`);
});

test('models that share rank 1 share the lead', async () => {
  // Too few votes between them to tell the two apart.
  const { get } = await site({
    pairs: [
      ['alpha', 'bravo', 26, 26, 8],
      ['alpha', 'charlie', 50, 5, 5],
      ['bravo', 'charlie', 50, 5, 5],
    ],
  });
  const { text } = await get('/leaderboard');
  assert.match(meta(text, 'name', 'description'), /^(Alpha 1 and Bravo 1|Bravo 1 and Alpha 1) share the lead among 3 AI models on VectorBench’s/);
});

test('the home page gets the same rows, and its section is shown', async () => {
  const { get } = await site();
  const home = await get('/');
  assert.match(home.text, /<section class="favorites" id="favorites" aria-labelledby="favorites-title" data-no-orbit data-prerendered>/);
  assert.match(home.text, /<table class="standings" id="standings" data-prerendered>/);
  assert.match(inside(home.text, 'ranked'), /<a class="model-name" href="\/models\/alpha">Alpha 1<\/a>/);
  // The home page's own description stays.
  assert.equal(meta(home.text, 'name', 'description'), 'Two AI models draw the same prompt as SVG.');
  assert.equal(home.text.includes('application/ld+json'), false);

  const headOnly = await get('/', { method: 'HEAD' });
  assert.equal(headOnly.status, 200);
  assert.equal(headOnly.headers.get('ETag'), null);
});

test('a model’s page is the template filled in, indexable, at its own address', async () => {
  const { get, ratings, total } = await site();
  const page = await get('/models/alpha');
  assert.equal(page.status, 200);
  const r = ratings().get('alpha');

  assert.match(page.text, /<title>Alpha 1 SVG benchmark rating \| VectorBench<\/title>/);
  assert.equal(meta(page.text, 'property', 'og:title'), 'Alpha 1 SVG benchmark rating | VectorBench');
  const description = `Alpha 1 (A Lab) is rank 1 of 3 on VectorBench’s blind AI SVG leaderboard: rated ${count(Math.round(r.rating))} from 130 votes, and its head-to-head record.`;
  assert.equal(meta(page.text, 'name', 'description'), description);
  assert.equal(meta(page.text, 'property', 'og:description'), description);
  // The template's noindex is gone; the only robots tag left lets Google show the picture large.
  assert.deepEqual([...page.text.matchAll(/<meta name="robots" content="([^"]*)">/g)].map((m) => m[1]), ['max-image-preview:large']);
  assert.equal(page.headers.get('X-Robots-Tag'), null);
  assert.equal(page.text.match(/<link rel="canonical" href="([^"]*)">/)[1], `${SITE}/models/alpha`);
  assert.equal(meta(page.text, 'property', 'og:url'), `${SITE}/models/alpha`);

  assert.equal(inside(page.text, 'model-name'), 'Alpha 1');
  assert.equal(
    inside(page.text, 'model-lede'),
    'Alpha 1, from A Lab, is rank 1 of 3 on VectorBench, where people compare two AI models’ SVGs for the same prompt without knowing which model made which.',
  );
  const facts = Object.fromEntries([...inside(page.text, 'model-facts').matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(facts, {
    Rank: '1 of 3',
    Rating: count(Math.round(r.rating)),
    '95% interval': `${count(Math.round(r.low))} to ${count(Math.round(r.high))}`,
    Votes: '130',
    'Won / lost / even': '90 / 28 / 12',
    'Win rate': '74%',
    'Reasoning setting': 'max',
  });

  const crumbs = graph(page.text, 'BreadcrumbList').itemListElement;
  assert.deepEqual(crumbs.map((c) => [c.name, c.item]), [
    ['VectorBench', `${SITE}/`],
    ['Leaderboard', `${SITE}/leaderboard`],
    ['Alpha 1', `${SITE}/models/alpha`],
  ]);
  const about = graph(page.text, 'WebPage').about;
  assert.equal(about['@type'], 'SoftwareApplication');
  assert.equal(about.name, 'Alpha 1');
  assert.deepEqual(about.creator, { '@type': 'Organization', name: 'A Lab' });
  assert.ok(total);
});

test('a model’s page gives its record against each opponent, strongest first', async () => {
  const { get, ratings } = await site();
  await get('/leaderboard'); // fits the ratings
  const r = ratings();
  const expected = (id, other) => `${Math.round(winProbability(Math.round(r.get(id).rating * 10) / 10, Math.round(r.get(other).rating * 10) / 10) * 100)}%`;
  const rows = (html) =>
    [...inside(html, 'rivals-rows').matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd][^>]*>(?:<a href="([^"]*)">)?([^<]*)/g)].map((c) => c[1] ? `${c[1]} ${c[2]}` : c[2]));

  // Bravo is the second id of one pair and the first of another.
  const bravo = rows((await get('/models/bravo')).text);
  assert.deepEqual(bravo, [
    ['/models/alpha Alpha 1', '60', '15', '40', '5', '29%', expected('bravo', 'alpha')],
    ['/models/charlie Charlie 1', '60', '35', '20', '5', '63%', expected('bravo', 'charlie')],
  ]);

  const alpha = rows((await get('/models/alpha')).text);
  const order = ['bravo', 'charlie', 'delta'].sort((x, y) => r.get(y).rating - r.get(x).rating);
  assert.deepEqual(alpha.map((row) => row[0].split(' ')[0]), order.map((id) => `/models/${id}`));
  assert.deepEqual(alpha.find((row) => row[0].startsWith('/models/delta')).slice(1, 6), ['10', '5', '3', '2', '60%']);
});

test('a model without enough votes has a page that says so, and a switched-off one has none', async () => {
  const { get } = await site();
  const { text, status } = await get('/models/delta');
  assert.equal(status, 200);
  assert.equal(inside(text, 'model-lede'), `Delta 1, from D Lab, has 10 votes so far on VectorBench. A model is ranked once it has ${MIN_VOTES_TO_RANK}.`);
  assert.match(meta(text, 'name', 'description'), /^Delta 1 \(D Lab\) has 10 votes so far on VectorBench’s/);
  assert.match(inside(text, 'model-facts'), /<dt>Rank<\/dt><dd>Not ranked yet<\/dd>/);
  assert.equal(inside(text, 'model-facts').includes('Reasoning setting'), false);

  // `arena -- model off` takes a model off the site: no page, and not on the leaderboard.
  // (A fresh site: the standings are held for a few seconds per isolate.)
  const off = await site();
  off.run(`UPDATE models SET active = 0 WHERE id = 'delta'`);
  assert.equal((await off.get('/models/delta')).status, 404);
});

test('an unknown model, or one with no votes, is the 404 page', async () => {
  const { get } = await site();
  for (const path of ['/models/nobody', '/models/echo', '/models/alpha/extra', '/models/%3Cscript%3E']) {
    const missing = await get(path);
    assert.equal(missing.status, 404, path);
    assert.equal(missing.text, NOT_FOUND);
  }
});

test('/models leads to the leaderboard, and a trailing slash is dropped', async () => {
  const { get } = await site();
  for (const path of ['/models', '/models/']) {
    const moved = await get(path);
    assert.equal(moved.status, 301);
    assert.equal(moved.headers.get('Location'), `${SITE}/leaderboard`);
  }
  const slashed = await get('/models/alpha/');
  assert.equal(slashed.status, 301);
  assert.equal(slashed.headers.get('Location'), `${SITE}/models/alpha`);
});

test('a page’s other spellings move to its address for good, in one hop', async () => {
  const { get } = await site();
  for (const [path, to] of Object.entries(MOVED)) {
    for (const method of ['GET', 'HEAD']) {
      const moved = await get(path, { method });
      assert.equal(moved.status, 301, `${method} ${path}`);
      assert.equal(moved.headers.get('Location'), SITE + to, path);
    }
  }
  assert.equal((await get('/faq/?ref=x')).headers.get('Location'), `${SITE}/faq?ref=x`);
  // Anything else the asset server answers is passed on as it is.
  assert.equal((await get('/nowhere/')).status, 404);
});

test('descriptions fit in a search result, however long the names', async () => {
  const long = { alpha: 'Alpha Ultra Long Name Model 9.9 Preview', bravo: 'Bravo Ultra Long Name Model 9.9 Preview', charlie: 'Charlie Ultra Long Name Model 9.9' };
  const { get } = await site({ names: long, pairs: [...PAIRS, ['bravo', 'delta', 25, 25, 2], ['charlie', 'delta', 30, 30, 2]] });
  for (const path of ['/leaderboard', '/models/alpha', '/models/bravo', '/models/delta']) {
    const description = meta((await get(path)).text, 'name', 'description').replace(/&[^;]+;/g, 'x');
    assert.ok(description.length <= 155, `${path}: ${description.length}`);
    assert.ok(description.includes('AI SVG'), path);
  }
});

test('a template missing one of its markers is a 404, not a broken page', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const { get } = await site({ pages: { ...PAGES, '/templates/model': PAGES['/templates/model'].replace('id="model-facts"', '') } });
  const page = await get('/models/alpha');
  assert.equal(page.status, 404);
  assert.equal(page.text, NOT_FOUND);
  assert.equal(logged.mock.callCount(), 1);

  // The same when the template isn't there at all.
  const { '/templates/model': _, ...rest } = PAGES;
  const absent = await site({ pages: rest });
  assert.equal((await absent.get('/models/alpha')).status, 404);
});

test('the sitemap lists a page for every model with votes', async () => {
  const { get } = await site();
  const map = await get('/sitemap.xml');
  assert.equal(map.status, 200);
  assert.match(map.headers.get('Content-Type'), /xml/);
  const today = new Date().toISOString().slice(0, 10);
  for (const id of ['alpha', 'bravo', 'charlie', 'delta']) {
    assert.ok(map.text.includes(`  <url>\n    <loc>${SITE}/models/${id}</loc>\n    <lastmod>${today}</lastmod>\n  </url>\n`), id);
  }
  assert.equal(map.text.includes('/models/echo'), false);
  assert.ok(map.text.includes(`<loc>${SITE}/</loc>`));
  assert.ok(map.text.trimEnd().endsWith('</urlset>'));
  assert.equal(map.text.match(/<\/urlset>/g).length, 1);
});

test('llms.txt describes the site and gives the standings as a table', async () => {
  const { get, ratings, total } = await site();
  const file = await get('/llms.txt');
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  const lines = file.text.split('\n');
  assert.equal(lines[0], '# VectorBench');
  assert.match(lines[2], /^> .*SVG.*Bradley-Terry.*95% intervals/);

  const r = ratings().get('alpha');
  assert.ok(lines.includes('| Rank | Model | Maker | Rating | 95% interval | Votes | Win rate |'));
  assert.ok(
    lines.includes(`| 1 | Alpha 1 | A Lab | ${count(Math.round(r.rating))} | ${count(Math.round(r.low))} to ${count(Math.round(r.high))} | 130 | 74% |`),
    file.text,
  );
  assert.ok(lines.some((line) => line.startsWith('| Not ranked yet | Delta 1 | D Lab |')));
  assert.ok(file.text.includes(`Updated ${new Date().toISOString().slice(0, 10)}, ${total} votes.`));

  for (const heading of ['## Standings', '## Pages', '## Models', '## Data', '## Optional']) assert.ok(lines.includes(heading), heading);
  for (const path of ['/leaderboard', '/arena', '/method', '/faq', '/partners', '/privacy', '/terms', '/api/leaderboard', '/models/alpha', '/models/delta']) {
    assert.match(file.text, new RegExp(`\\]\\(${SITE}${path}\\): \\S`), path);
  }
  assert.equal(file.text.includes('/models/echo'), false);
  // Outside drawings come in through Partners; the Launch pad is gone.
  assert.equal(file.text.includes('/launchpad'), false);
  assert.match(file.text, /quote the leaderboard and link to it, with credit to VectorBench/);
  assert.equal(file.text.includes('!'), false);
});

test('a name from the database is escaped wherever it is written', async () => {
  const name = 'Al<b>pha & "Co"';
  const { get } = await site({ names: { alpha: name, bravo: '</script><script>alert(1)</script>' } });
  const escaped = 'Al&lt;b&gt;pha &amp; &quot;Co&quot;';

  const board = await get('/leaderboard');
  assert.ok(inside(board.text, 'ranked').includes(`<a class="model-name" href="/models/alpha">${escaped}</a>`));
  assert.ok(meta(board.text, 'name', 'description').startsWith(`${escaped} leads 3 AI models`));
  assert.equal(board.text.includes('<b>pha'), false);
  assert.equal(board.text.includes('<script>alert'), false);
  // In JSON-LD the name is itself again once parsed, and can't close the script.
  assert.deepEqual(graph(board.text, 'ItemList').itemListElement.slice(0, 2).map((item) => item.name), [name, '</script><script>alert(1)</script>']);

  const page = await get('/models/alpha');
  assert.equal(inside(page.text, 'model-name'), escaped);
  assert.match(page.text, new RegExp(`<title>${escaped.replace(/[&]/g, '\\$&')} SVG benchmark rating \\| VectorBench</title>`));
  assert.ok(meta(page.text, 'name', 'description').startsWith(`${escaped} (A Lab)`));
  assert.equal(page.text.includes('<b>pha'), false);
  assert.equal(page.text.includes('<script>alert'), false);
  assert.equal(graph(page.text, 'WebPage').about.name, name);
  assert.ok(inside(page.text, 'rivals-rows').includes('&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('before the leaderboard opens, nothing about the standings leaves', async () => {
  const { get } = await site({ open: false });

  for (const path of ['/', '/leaderboard', '/sitemap.xml']) {
    const page = await get(path);
    assert.equal(page.status, 200, path);
    assert.equal(page.text, PAGES[path], path);
  }
  for (const id of ['alpha', 'delta', 'echo']) {
    const page = await get(`/models/${id}`);
    assert.equal(page.status, 404);
    assert.equal(page.text, NOT_FOUND);
  }
  const file = await get('/llms.txt');
  assert.equal(file.status, 200);
  assert.ok(file.text.includes('## Pages'));
  for (const leak of ['Alpha', 'Bravo', 'Delta', '/models/', '## Standings', '## Models', '| Rank |']) {
    assert.equal(file.text.includes(leak), false, leak);
  }
});

test('if the database fails, the page is the plain static file', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const { get, env } = await site();
  const down = async () => {
    throw new Error('D1 is down');
  };
  const statement = { bind: () => statement, first: down, all: down, run: down };
  env.DB = { prepare: () => statement, batch: down };

  const board = await get('/leaderboard');
  assert.equal(board.status, 200);
  assert.equal(board.text, PAGES['/leaderboard']);
  assert.equal((await get('/')).text, PAGES['/']);
  assert.equal((await get('/sitemap.xml')).text, PAGES['/sitemap.xml']);
  assert.equal((await get('/models/alpha')).status, 404);
  const file = await get('/llms.txt');
  assert.equal(file.status, 200);
  assert.equal(file.text.includes('## Standings'), false);
  assert.ok(logged.mock.callCount() >= 5);
});

test('other pages, and other methods, are left to the static files', async () => {
  const { get } = await site({ pages: { ...PAGES, '/faq': 'the faq' } });
  assert.equal((await get('/faq')).text, 'the faq');
  assert.equal((await get('/leaderboard', { method: 'POST' })).text, PAGES['/leaderboard']);
});

test('staging keeps every page out of search engines', async () => {
  const { get } = await site({ vars: { STAGING: '1' } });
  for (const path of ['/leaderboard', '/models/alpha', '/llms.txt']) {
    const page = await get(path);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  }
  assert.equal((await get('/robots.txt')).text, 'User-agent: *\nDisallow: /\n');
});

test('views of the model pages are counted together', async () => {
  const { env, DB } = await site();
  const { default: worker } = await import(`../worker/index.js?seo=${++copies}`);
  for (const path of ['/models/alpha', '/models/bravo', '/models/made-up', '/models/a/b']) {
    const request = new Request(`${SITE}/api/hit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE }, body: JSON.stringify({ path, referrer: '' }) });
    assert.equal((await worker.fetch(request, env, { waitUntil() {} })).status, 204);
  }
  const rows = DB.sqlite.prepare(`SELECT path, views FROM page_views ORDER BY path`).all().map((r) => [r.path, r.views]);
  assert.deepEqual(rows, [['/models', 3], ['other', 1]]);
});
