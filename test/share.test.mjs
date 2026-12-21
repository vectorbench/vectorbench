// Share links (worker/share.js): handed out with the answer to a vote, and
// good for a page of link-preview tags that sends a browser on to the arena.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { warm } from '../workers/warm/src/index.js';
import { cardLayout, frameSvg, newShareCode, paintsWithCssVariables, pictureLayout, pictureSize, readShareToken, shareToken, sizedSvg, submittedBy } from '../worker/share.js';

const SITE = 'https://vectorbench.ai';
const svg = (label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><title>${label}</title><rect width="20" height="10"/></svg>`;

let copies = 0;

async function arena({ media = null, warmer = null } = {}) {
  const { default: worker } = await import(`../worker/index.js?share=${++copies}`);
  const DB = openLocalD1();
  const at = new Date().toISOString();
  const run = (sql, ...values) => DB.sqlite.prepare(sql).run(...values);
  for (const id of ['alpha', 'bravo']) run(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, 'Lab', ?)`, id, `${id} <5>`, at);
  run(`INSERT INTO prompts (id, text, created_at) VALUES ('fox', 'A fox & a "hen"', ?)`, at);
  for (const m of ['alpha', 'bravo']) {
    run(
      `INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, credit_platform, credit_handle, created_at)
       VALUES (?, 'fox', ?, ?, ?, 'live', 'community', ?, ?, ?)`,
      `fox-${m}`, m, svg(m), `hash-${m}`, m === 'alpha' ? 'x' : null, m === 'alpha' ? 'someone' : null, at,
    );
  }
  // The first share links were signed with the IP_SALT of the time, kept since as SHARE_LEGACY_SECRET.
  const env = { DB, SESSION_SECRET: 'session-secret', IP_SALT: 'a-newer-salt', SHARE_LEGACY_SECRET: 'test-secret', ASSETS: { fetch: async () => new Response('a static page') }, ...(media ? { MEDIA: media } : {}), ...(warmer ? { WARM: warmer } : {}) };
  const call = async (path, init = {}) => {
    const response = await worker.fetch(new Request(SITE + path, init), env, { waitUntil: () => {} });
    return { status: response.status, headers: response.headers, text: await response.text() };
  };
  return { DB, call };
}

async function voteOnce({ DB, call }) {
  const dealt = await call('/api/matchup');
  const cookie = dealt.headers.getSetCookie()[0].split(';')[0];
  const { matchup } = JSON.parse(dealt.text);
  DB.sqlite.prepare(`UPDATE matchups SET created_at = ? WHERE id = ?`).run(new Date(Date.now() - 5000).toISOString(), matchup.id);
  const voted = await call('/api/votes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: SITE, Cookie: cookie },
    body: JSON.stringify({ matchup: matchup.id, outcome: 'left' }),
  });
  assert.equal(voted.status, 200);
  return JSON.parse(voted.text);
}

test('a token is only good for the drawing it was signed for', async () => {
  const token = await shareToken('secret', 'fox-alpha');
  assert.equal(await readShareToken('secret', token), 'fox-alpha');
  assert.equal(await readShareToken('other', token), null);
  assert.equal(await readShareToken('secret', token.replace('alpha', 'bravo')), null);
  assert.equal(await readShareToken('secret', 'fox-alpha'), null);
});

test('the credit line names the handle the way the arena does', () => {
  assert.equal(submittedBy({ platform: 'x', handle: 'someone' }), 'Submitted by @someone on X');
  assert.equal(submittedBy({ platform: 'discord', handle: 'some.one' }), 'Submitted by some.one on Discord');
  assert.equal(
    submittedBy({ platform: 'x', handle: 'legit_api', also: { platform: 'discord', handle: 'legitdev' } }),
    'Submitted by @legit_api on X / legitdev on Discord',
  );
  assert.equal(
    submittedBy({ platform: 'discord', handle: 'legitdev', also: { platform: 'x', handle: 'legit_api' } }),
    'Submitted by @legit_api on X / legitdev on Discord',
  );
  assert.equal(submittedBy(null), null);
});

test('a share code is ten digits', () => {
  const codes = new Set(Array.from({ length: 200 }, newShareCode));
  for (const code of codes) assert.match(code, /^\d{10}$/);
  assert.equal(codes.size, 200);
});

test('a drawing painted with CSS variables goes to Chrome; one that only animates with them stays with resvg', () => {
  assert.equal(paintsWithCssVariables('<g fill="var(--c)"><path d="M0 0h9"/></g>'), true);
  assert.equal(paintsWithCssVariables('<style>.a{stroke: var(--b)}</style>'), true);
  assert.equal(paintsWithCssVariables('<style>@keyframes r{from{transform:rotate(var(--a))}}</style>'), false);
  assert.equal(paintsWithCssVariables(svg('plain')), false);
});

test('the picture is the drawing’s own shape, with nothing beside it', () => {
  assert.deepEqual(pictureSize(svg('wide')), { width: 800, height: 400 });
  assert.deepEqual(pictureSize('<svg width="50" height="100"><rect/></svg>'), { width: 400, height: 800 });
  assert.deepEqual(pictureSize('<svg><rect/></svg>'), { width: 800, height: 800 });
  // A sliver is held to a shape a preview can show.
  assert.deepEqual(pictureSize('<svg viewBox="0 0 1000 10"><rect/></svg>'), { width: 800, height: 320 });
  const layout = pictureLayout(svg('wide'));
  assert.deepEqual(layout, { width: 800, height: 400, x: 0, y: 0, w: 800, h: 400, card: false });
  const picture = frameSvg(layout, 'data:image/png;base64,AA');
  assert.match(picture, /^<svg [^>]*width="800" height="400"/);
  assert.match(picture, /<image href="data:image\/png;base64,AA" x="0" y="0" width="800" height="400"\/>/);
  assert.doesNotMatch(picture, /#000000/);
  // The drawing is drawn alone at its size in the layout, before it is placed.
  assert.match(sizedSvg(svg('wide'), 800, 400), /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 20 10" width="800" height="400"><title>wide/);
});

test('the card holds the drawing in its own shape', () => {
  const layout = cardLayout(svg('wide'));
  assert.deepEqual(layout, { width: 1200, height: 630, x: 24, y: 27, w: 1152, h: 576, card: true });
  const card = frameSvg(layout, 'data:image/png;base64,AA');
  assert.match(card, /<svg [^>]*width="1200" height="630"/);
  assert.match(card, /<rect width="1200" height="630" fill="#000000"\/>/);
  // A drawing with a size and no viewBox is scaled by the size it gave.
  const tall = '<svg width="50" height="100" data-a="x>y"><rect/></svg>';
  assert.deepEqual(cardLayout(tall), { width: 1200, height: 630, x: 455, y: 24, w: 291, h: 582, card: true });
  assert.match(sizedSvg(tall, 291, 582), /^<svg data-a="x>y" viewBox="0 0 50 100" width="291" height="582"><rect\/>/);
});

test('a vote answers with a share link for each drawing; its page has the preview tags and sends browsers to the arena', async () => {
  const site = await arena();
  const result = await voteOnce(site);
  for (const side of ['left', 'right']) assert.match(result[side].share, /^\/s\/\d{10}$/);
  assert.notEqual(result.left.share, result.right.share);
  const of = (id) => [result.left, result.right].find((s) => s.model.id === id).share;

  const credited = await site.call(of('alpha'));
  assert.equal(credited.status, 200);
  assert.match(credited.headers.get('Content-Type'), /^text\/html/);
  assert.match(credited.text, /<meta property="og:title" content="alpha &lt;5&gt;">/);
  assert.match(credited.text, /<meta property="og:description" content="“A fox &amp; a &quot;hen&quot;” · Submitted by @someone on X">/);
  assert.ok(credited.text.includes(`<meta property="og:image" content="${SITE}/api/share/${of('alpha').slice(3)}.png">`));
  assert.ok(credited.text.includes(`<meta name="twitter:image" content="${SITE}/api/share/card/${of('alpha').slice(3)}.png">`));
  assert.match(credited.text, /<meta property="og:image:width" content="800">\n<meta property="og:image:height" content="400">/);
  assert.match(credited.text, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(credited.text, /location\.replace\('\/arena'\)/);
  assert.match(credited.text, /noindex/);

  // A stealth model's code name is marked as one.
  site.DB.sqlite.prepare(`UPDATE models SET prerelease = 1 WHERE id = 'alpha'`).run();
  const stealth = await site.call(of('alpha') + '/');
  assert.match(stealth.text, /<meta property="og:title" content="alpha &lt;5&gt; · Stealth test model">/);
  assert.match(stealth.text, /<meta name="twitter:title" content="alpha &lt;5&gt; · Stealth test model">/);

  const uncredited = await site.call(of('bravo'));
  assert.doesNotMatch(uncredited.text, /Submitted by/);
  assert.match(uncredited.text, /og:description" content="“A fox &amp; a &quot;hen&quot;”/);
});

test('a link nobody was given, or to a drawing that was turned down, goes to the arena and names no model', async () => {
  const site = await arena();
  const result = await voteOnce(site);
  for (const path of ['/s/fox-alpha', '/s/fox-alpha-00000000000000000000', '/s/nonsense', '/s/0000000000']) {
    const answer = await site.call(path, { redirect: 'manual' });
    assert.equal(answer.status, 302);
    assert.equal(answer.headers.get('Location'), `${SITE}/arena`);
  }
  assert.equal((await site.call('/api/share/fox-alpha-00000000000000000000.png')).status, 404);
  assert.equal((await site.call('/api/share/card/0000000000.png')).status, 404);

  site.DB.sqlite.prepare(`UPDATE entries SET status = 'rejected' WHERE id = 'fox-alpha'`).run();
  const share = [result.left, result.right].find((s) => s.model.id === 'alpha').share;
  assert.equal((await site.call(share, { redirect: 'manual' })).status, 302);
});

test('a drawing keeps its code from one vote to the next, and the first, signed links still open', async () => {
  const site = await arena();
  const first = await voteOnce(site);
  const codes = () => site.DB.sqlite.prepare(`SELECT entry_id, code FROM shares ORDER BY entry_id`).all();
  const before = codes();
  assert.equal(before.length, 2);
  site.DB.sqlite.prepare(`DELETE FROM votes`).run();
  const again = await voteOnce(site);
  assert.deepEqual(codes(), before);
  assert.deepEqual([again.left.share, again.right.share].sort(), [first.left.share, first.right.share].sort());

  const old = await site.call(`/s/${await shareToken('test-secret', 'fox-alpha')}`);
  assert.equal(old.status, 200);
  assert.match(old.text, /og:title" content="alpha &lt;5&gt;"/);
});

// resvg 2.6.2 panics on a layer lying wholly more than twice the canvas's
// size outside it; worker/share.js drops the instance and starts a fresh one.
test('a resvg panic is survived by starting a fresh instance', async () => {
  const { readFileSync } = await import('node:fs');
  const { createResvg } = await import('../worker/vendor/resvg-wasm.js');
  const wasm = await WebAssembly.compile(readFileSync(new URL('../node_modules/@resvg/resvg-wasm/index_bg.wasm', import.meta.url)));
  const draw = async (resvg, code) => {
    const r = new resvg.Resvg(code);
    const image = r.render();
    const png = image.asPng();
    image.free();
    r.free();
    return png;
  };
  const first = createResvg();
  await first.initWasm(wasm);
  const panics = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="250" width="5" height="5" opacity=".5"/></svg>`;
  await assert.rejects(draw(first, panics), /unreachable/);
  const fresh = createResvg();
  await fresh.initWasm(wasm);
  const png = await draw(fresh, svg('fine'));
  assert.equal(String.fromCharCode(...png.subarray(1, 4)), 'PNG');
});

// A bucket with a few files in it, as far as the Worker uses one.
function bucket(files) {
  const bytes = (key) => files.get(key);
  return {
    head: async (key) => (files.has(key) ? { size: bytes(key).length } : null),
    get: async (key, options = {}) => {
      if (!files.has(key)) return null;
      const all = bytes(key);
      const match = /bytes=(\d+)-(\d*)/.exec(options.range?.get?.('Range') ?? '');
      const offset = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Number(match[2]) : all.length - 1;
      const part = all.slice(offset, end + 1);
      return { size: all.length, body: part, range: match ? { offset, length: part.length } : undefined, arrayBuffer: async () => part.buffer };
    },
    put: async () => {},
    list: async () => ({ objects: [], truncated: false }),
  };
}

test('a drawing that moves carries its video once there is one; a still one never does', async () => {
  const video = new Uint8Array(1000).map((_, i) => i % 251);
  const files = new Map();
  const site = await arena({ media: bucket(files) });
  const result = await voteOnce(site);
  const share = [result.left, result.right].find((s) => s.model.id === 'alpha').share;
  const code = share.slice(3);
  const entry = `UPDATE entries SET animated = 1 WHERE id = 'fox-alpha'`;
  files.set('share/own-v2/hash-alpha.png', new Uint8Array(4));

  // Moving, but no video made yet: the page is the usual one.
  site.DB.sqlite.prepare(entry).run();
  assert.doesNotMatch((await site.call(share)).text, /og:video/);
  assert.equal((await site.call(`/api/share/${code}.mp4`)).status, 404);

  files.set('share/video/v1/hash-alpha.mp4', video);
  const page = (await site.call(share)).text;
  assert.ok(page.includes(`<meta property="og:video" content="${SITE}/api/share/${code}.mp4">`));
  assert.match(page, /<meta property="og:video:type" content="video\/mp4">\n<meta property="og:video:width" content="720">\n<meta property="og:video:height" content="360">/);
  assert.match(page, /<meta property="og:type" content="video.other">/);
  assert.match(page, /<meta name="twitter:card" content="summary_large_image">/);

  const whole = await site.call(`/api/share/${code}.mp4`);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('Content-Type'), 'video/mp4');
  assert.equal(whole.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(whole.headers.get('Content-Length'), '1000');

  const part = await site.call(`/api/share/${code}.mp4`, { headers: { Range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('Content-Range'), 'bytes 10-19/1000');
  assert.equal(part.headers.get('Content-Length'), '10');

  // A still drawing with a video in the bucket (it was edited) doesn't advertise it.
  site.DB.sqlite.prepare(`UPDATE entries SET animated = 0 WHERE id = 'fox-alpha'`).run();
  assert.doesNotMatch((await site.call(share)).text, /og:video/);
});

test('pressing Share has the warm Worker fetch the link from beside Discord', async () => {
  const asked = [];
  const site = await arena({ warmer: { fetch: async (address, init) => (asked.push([address, init.method]), Response.json({ ok: true })) } });
  const post = (payload, headers = {}) =>
    site.call('/api/warm', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE, ...headers }, body: JSON.stringify(payload) });
  assert.equal((await post({ code: '0123456789' })).status, 204);
  assert.deepEqual(asked, [['https://warm/0123456789', 'POST']]);
  for (const code of ['012345678', '0123456789/x', 12345678901, null]) assert.equal((await post({ code })).status, 400);
  assert.equal((await post({ code: '0123456789' }, { Origin: 'https://elsewhere.example' })).status, 403);
  assert.equal(asked.length, 1);
  // Staging has no warm Worker: the press is still answered.
  assert.equal((await (await arena()).call('/api/warm', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE }, body: '{"code":"0123456789"}' })).status, 204);
});

test('the warm Worker fetches the page, then each picture and video its tags name, and nothing else', async () => {
  const fetched = [];
  const page = `<!doctype html><meta property="og:image" content="${SITE}/api/share/0123456789.png">
<meta property="og:video" content="${SITE}/api/share/0123456789.mp4"><meta property="og:video:secure_url" content="${SITE}/api/share/0123456789.mp4">
<meta name="twitter:image" content="${SITE}/api/share/card/0123456789.png"><meta property="og:image" content="https://elsewhere.example/x.png">`;
  const fetcher = async (address) => {
    fetched.push(address);
    const html = address.includes('/s/');
    return new Response(html ? page : new Uint8Array(5), {
      headers: { 'Content-Type': html ? 'text/html; charset=utf-8' : 'image/png', 'cf-cache-status': html ? 'MISS' : 'HIT', 'cf-ray': 'a645e75a89ae7135-ATL' },
    });
  };
  const report = await warm('0123456789', fetcher);
  assert.deepEqual(fetched.sort(), [`${SITE}/api/share/0123456789.mp4`, `${SITE}/api/share/0123456789.png`, `${SITE}/api/share/card/0123456789.png`, `${SITE}/s/0123456789`]);
  assert.deepEqual(report.page, { path: '/s/0123456789', status: 200, cache: 'MISS', colo: 'ATL', bytes: new TextEncoder().encode(page).byteLength });
  assert.equal(report.media.length, 3);
  assert.ok(report.media.every((m) => m.colo === 'ATL' && m.cache === 'HIT' && m.bytes === 5 && !('text' in m)));
  // A link that isn't live (sent on to the arena) has nothing more to fetch.
  fetched.length = 0;
  const gone = await warm('0123456789', async (address) => (fetched.push(address), new Response(null, { status: 302, headers: { Location: `${SITE}/arena` } })));
  assert.deepEqual([gone.page.status, gone.media, fetched.length], [302, [], 1]);
  assert.deepEqual(await warm('../etc'), { error: 'not a share code' });
});
