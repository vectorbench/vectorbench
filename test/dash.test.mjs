// The owner's dashboard (worker/dash.js): who gets in, the site's numbers, and
// approving the drafts Grok Bot held, with X stood in for.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { seal } from '../worker/apply.js';
import { OWNER_MS, isOwner } from '../worker/dash.js';
import { oauthHeader, weightedLength } from '../worker/xsend.js';

const SITE = 'https://vectorbench.ai';
const X_KEYS = { X_API_KEY: 'ck', X_API_SECRET: 'cs', X_ACCESS_TOKEN: 'at', X_ACCESS_SECRET: 'as' };

let copies = 0;

/** A stand-in for the R2 bucket. */
function bucket() {
  const kept = new Map();
  return {
    kept,
    put: async (key, bytes, options) => void kept.set(key, { bytes, type: options?.httpMetadata?.contentType }),
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, arrayBuffer: async () => kept.get(key).bytes } : null),
    delete: async (key) => void kept.delete(key),
  };
}

async function dash({ vars = {} } = {}) {
  const { default: worker } = await import(`../worker/index.js?dash=${++copies}`);
  const env = {
    DB: openLocalD1(),
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    MEDIA: bucket(),
    SESSION_SECRET: 'test-secret',
    OWNER_EMAIL: 'owner@example.com',
    ...vars,
  };
  const owner = `vb_owner=${await seal('test-secret', 'owner', { s: '1', e: 'owner@example.com' }, OWNER_MS)}`;
  async function call(path, { method = 'GET', as = null, body, raw, type, origin = SITE } = {}) {
    const headers = {};
    if (as === 'owner') headers.Cookie = owner;
    if (typeof as === 'string' && as.includes('=')) headers.Cookie = as;
    if (method !== 'GET' && origin) headers.Origin = origin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (raw) headers['Content-Type'] = type;
    const response = await worker.fetch(new Request(SITE + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }), env, { waitUntil() {} });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: response.status, data, text, headers: response.headers };
  }
  return { env, call };
}

test('only the owner sees /dash; everyone else gets the 404', async () => {
  const { call } = await dash();
  assert.equal((await call('/dash')).status, 404);
  assert.equal((await call('/dash', { as: 'vb_owner=abc.def' })).status, 404);
  const stale = `vb_owner=${await seal('test-secret', 'owner', { s: '1', e: 'owner@example.com' }, -1000)}`;
  assert.equal((await call('/dash', { as: stale })).status, 404);
  const forged = `vb_owner=${await seal('another-secret', 'owner', { s: '1', e: 'owner@example.com' }, OWNER_MS)}`;
  assert.equal((await call('/dash', { as: forged })).status, 404);

  const page = await call('/dash', { as: 'owner' });
  assert.equal(page.status, 200);
  assert.match(page.text, /Grok Bot on X/);
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  assert.match(page.headers.get('X-Robots-Tag'), /noindex/);
});

test('with no owner set, nobody gets in', async () => {
  const { call } = await dash({ vars: { OWNER_EMAIL: '' } });
  assert.equal((await call('/dash', { as: 'owner' })).status, 404);
  assert.equal((await call('/api/dash/overview', { as: 'owner' })).status, 404);
});

test('the API is a plain 404 for strangers, and the news reader’s endpoints are gone', async () => {
  const { call } = await dash();
  for (const path of ['/api/dash/overview', '/api/dash/media/abcdef']) {
    const answer = await call(path);
    assert.equal(answer.status, 404);
    assert.equal(answer.data.error, 'No such endpoint.');
  }
  for (const [method, path] of [['GET', '/seen'], ['GET', '/news'], ['POST', '/drafts'], ['POST', '/reacts'], ['POST', '/news/run'], ['POST', '/posts']]) {
    assert.equal((await call('/api/dash' + path, { method, as: 'owner', body: method === 'POST' ? {} : undefined })).status, 404, path);
    assert.equal((await call('/api/dash' + path, { method, origin: null, body: method === 'POST' ? {} : undefined })).status, 404, path);
  }
});

test('the owner is the verified Google address in OWNER_EMAIL', () => {
  const env = { OWNER_EMAIL: 'Owner@Example.com' };
  assert.equal(isOwner({ provider: 'google', email: 'owner@example.com', emailVerified: true }, env), true);
  assert.equal(isOwner({ provider: 'google', email: 'owner@example.com', emailVerified: false }, env), false);
  assert.equal(isOwner({ provider: 'discord', email: 'owner@example.com', emailVerified: true }, env), false);
  assert.equal(isOwner({ provider: 'google', email: 'other@example.com', emailVerified: true }, env), false);
  assert.equal(isOwner({ provider: 'google', email: '', emailVerified: true }, {}), false);
});

test('the overview carries the site’s numbers', async () => {
  const { call } = await dash();
  const { status, data } = await call('/api/dash/overview', { as: 'owner' });
  assert.equal(status, 200);
  assert.equal(data.site.counts.votes, 0);
  assert.equal(data.site.votes.length, 14);
  assert.equal(data.x.api, false);
  assert.equal(data.x.bot, false);
  assert.equal(data.x.grokToday, 0);
  assert.ok(Array.isArray(data.outreach));
});

test('a session on a to-do row comes through to /dash, in one of three states', async () => {
  const { env, call } = await dash();
  const { insert, update } = await import('../scripts/todo.mjs');
  await env.DB.prepare(insert({ command: 'example-row', text: 'Credits', flags: { lab: 'Example Lab', due: '2026-12-15' } })).run();
  await env.DB.prepare(update({ id: 'example-row', command: 'approval', text: 'Post the follow-up in the Gemini API forum thread', flags: { session: 'google-follow-up' } })).run();
  const row = (await call('/api/dash/overview', { as: 'owner' })).data.outreach.find((o) => o.id === 'example-row');
  assert.equal(row.agent, 'approval');
  assert.equal(row.agent_ask, 'Post the follow-up in the Gemini API forum thread');
  assert.equal(row.agent_session, 'google-follow-up');
  assert.ok(row.agent_at);
  await env.DB.prepare(update({ id: 'example-row', command: 'done', text: '', flags: {} })).run();
  const done = (await call('/api/dash/overview', { as: 'owner' })).data.outreach.find((o) => o.id === 'example-row');
  assert.equal(done.agent, null);
  assert.equal(done.agent_ask, null);
  await assert.rejects(env.DB.prepare(`UPDATE outreach SET agent = 'sleeping' WHERE id = 'example-row'`).run());
});

test('the outreach tracker keeps where each ask stands', async () => {
  const { env, call } = await dash();
  await env.DB.prepare(`INSERT INTO outreach (id, lab, title, updated_at) VALUES ('example-ask', 'Example Lab', 'Credits', '2026-01-01T00:00:00.000Z')`).run();
  const sent = await call('/api/dash/outreach/example-ask', { method: 'POST', as: 'owner', body: { status: 'sent', note: 'to devrel' } });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.outreach.status, 'sent');
  assert.equal(sent.data.outreach.note, 'to devrel');
  assert.ok(sent.data.outreach.sent_at);
  assert.match(sent.data.outreach.due, /^\d{4}-\d{2}-\d{2}$/); // a follow-up a week on
  const granted = await call('/api/dash/outreach/example-ask', { method: 'POST', as: 'owner', body: { status: 'granted' } });
  assert.equal(granted.data.outreach.due, null);
  assert.equal((await call('/api/dash/outreach/example-ask', { method: 'POST', as: 'owner', body: { status: 'won' } })).status, 400);
  assert.equal((await call('/api/dash/outreach/example-ask', { method: 'POST', as: 'owner', body: { due: 'soon' } })).status, 400);
  assert.equal((await call('/api/dash/outreach/nobody', { method: 'POST', as: 'owner', body: { status: 'sent' } })).status, 404);
  assert.equal((await call('/api/dash/outreach/example-ask', { method: 'POST', as: 'owner', origin: 'https://evil.example', body: { status: 'sent' } })).status, 403);
});

test('outreach rows per person: channels backfilled, touches kept, the latest one on /dash', async () => {
  const { env, call } = await dash();
  const { insert, matchMail, parse, replies, touch } = await import('../scripts/todo.mjs');
  const run = async (statements) => { for (const statement of [].concat(statements)) await env.DB.prepare(statement).run(); };
  const overview = async () => (await call('/api/dash/overview', { as: 'owner' })).data.outreach;
  // The older rows came through the rebuild, each with the channel it went by.
  const before = await overview();
  assert.ok(before.every((o) => o.person === null && o.touches === 0 && o.touch_at === null));

  await run(insert(parse(['add', 'deepmind-doe-email', 'Email to Jane Doe', '--lab', 'Google DeepMind', '--person', 'Jane Doe', '--channel', 'email', '--address', 'jane@deepmind.example', '--wave', '1'])));
  await run(touch(parse(['touch', 'deepmind-doe-email', 'out', 'Letter on launch-day access', '--ref', '3f9a1c2b7d0e'])));
  let row = (await overview()).find((o) => o.id === 'deepmind-doe-email');
  assert.equal(row.status, 'sent');
  assert.ok(row.sent_at);
  assert.equal(row.touch_direction, 'out');
  assert.equal(row.touch_channel, 'email');
  assert.equal(row.touches, 1);

  const { matches } = matchMail([{ id: 'mx-0000000a', received_at: new Date().toISOString(), from_address: 'jane@deepmind.example', subject: 'Re: launch-day access' }], [row]);
  for (const reply of replies(matches, new Set())) await run(reply.sql);
  row = (await overview()).find((o) => o.id === 'deepmind-doe-email');
  assert.equal(row.status, 'replied');
  assert.equal(row.due, new Date().toISOString().slice(0, 10));
  assert.equal(row.touch_direction, 'in');
  assert.equal(row.touch_summary, 'Email: Re: launch-day access');
  assert.equal(row.touches, 2);

  // Talking is a status; a reply later doesn't move it back to replied.
  assert.equal((await call('/api/dash/outreach/deepmind-doe-email', { method: 'POST', as: 'owner', body: { status: 'talking' } })).data.outreach.status, 'talking');
  await run(touch(parse(['touch', 'deepmind-doe-email', 'in', 'Call booked'])));
  assert.equal((await overview()).find((o) => o.id === 'deepmind-doe-email').status, 'talking');

  // Marked sent on /dash: a touch out, so the LinkedIn notes the owner sends himself have a history too.
  await run(insert(parse(['add', 'deepmind-doe-linkedin', 'LinkedIn note to Jane Doe', '--lab', 'Google DeepMind', '--person', 'Jane Doe', '--channel', 'linkedin', '--ask', 'Hi Jane'])));
  const marked = (await call('/api/dash/outreach/deepmind-doe-linkedin', { method: 'POST', as: 'owner', body: { status: 'sent' } })).data.outreach;
  assert.equal(marked.touch_summary, 'Marked sent on /dash');
  assert.equal(marked.touch_channel, 'linkedin');

  await assert.rejects(env.DB.prepare(`UPDATE outreach SET channel = 'fax' WHERE id = 'deepmind-doe-email'`).run());
  await assert.rejects(env.DB.prepare(`UPDATE outreach SET status = 'won' WHERE id = 'deepmind-doe-email'`).run());
  await assert.rejects(env.DB.prepare(`INSERT INTO outreach_touches (row_id, at, direction, summary) VALUES ('x', 'now', 'sideways', 'x')`).run());
});

test('drawings waiting for review show to the owner only, sandboxed', async () => {
  const { env, call } = await dash();
  const at = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO prompts (id, text, created_at) VALUES ('p1', 'a lighthouse', ?)`).bind(at).run();
  await env.DB.prepare(`INSERT INTO entries (id, prompt_id, model_claim, svg, svg_hash, status, source, credit_platform, credit_handle, created_at) VALUES ('e1pending', 'p1', 'Mystery 1', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'h1', 'pending', 'community', 'x', 'someone', ?)`).bind(at).run();
  const { data } = await call('/api/dash/overview', { as: 'owner' });
  assert.equal(data.site.pending.length, 1);
  assert.equal(data.site.pending[0].model, 'Mystery 1');
  assert.equal(data.site.pending[0].prompt, 'a lighthouse');
  const shown = await call('/api/dash/drawings/e1pending', { as: 'owner' });
  assert.equal(shown.status, 200);
  assert.match(shown.headers.get('Content-Type'), /^image\/svg\+xml/);
  assert.match(shown.headers.get('Content-Security-Policy'), /sandbox/);
  assert.equal((await call('/api/dash/drawings/e1pending')).status, 404);
});


/** A draft Grok Bot held for the owner, as worker/bot.js writes one, with a picture on it. */
async function held(env, { id = 'held-one', text = 'Its lighthouse, first answer kept.', replyTo = '55', quote = false, sourceUrl = 'https://x.com/someone/status/55', createdAt = new Date().toISOString() } = {}) {
  env.DB.sqlite
    .prepare(
      `INSERT INTO x_posts (id, kind, priority, text, quote, source, source_url, source_text, link_source, author, reply_to, created_at, updated_at)
       VALUES (?, 'site', 0, ?, ?, 'grok-bot', ?, 'Grok Bot held this for you: a reply.', 0, 'grok', ?, ?, ?)`,
    )
    .run(id, text, quote ? 1 : 0, sourceUrl, replyTo, createdAt, createdAt);
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  await env.MEDIA.put(`x/m-${id}`, png, { httpMetadata: { contentType: 'image/png' } });
  env.DB.sqlite.prepare(`INSERT INTO x_media (id, post_id, type, name, bytes, attached, created_at) VALUES (?, ?, 'image/png', 'card.png', 7, 1, ?)`).run(`m-${id}`, id, createdAt);
  return id;
}

test('the posts are Grok Bot’s: what it held for the owner, and what went out', async () => {
  const { env, call } = await dash();
  const at = new Date().toISOString();
  await held(env);
  const add = env.DB.sqlite.prepare(`INSERT INTO x_posts (id, kind, status, text, author, created_at, updated_at, sent_at) VALUES (?, 'site', ?, ?, ?, ?, ?, ?)`);
  add.run('grok-sent', 'sent', 'Out on its own', 'grok', at, at, at);
  add.run('old-sent', 'sent', 'Posted from the old queue', null, at, at, at);
  add.run('old-draft', 'draft', 'A leftover draft from the news reader', null, at, at, null);
  const { data } = await call('/api/dash/overview', { as: 'owner' });
  assert.deepEqual(data.posts.map((p) => p.id).sort(), ['grok-sent', 'held-one', 'old-sent']);
  const draft = data.posts.find((p) => p.id === 'held-one');
  assert.equal(draft.media.length, 1);
  assert.equal(draft.reply_to, '55');
  assert.equal(data.x.grokToday, 1);
});

test('past 100 posts the held drafts still come through, with their pictures (D1 binds at most 100 parameters)', async () => {
  const { env, call } = await dash();
  await held(env);
  const add = env.DB.sqlite.prepare(`INSERT INTO x_posts (id, kind, status, text, author, created_at, updated_at, sent_at) VALUES (?, 'site', 'sent', ?, 'grok', ?, ?, ?)`);
  const at = new Date().toISOString();
  for (let i = 0; i < 150; i++) add.run(`sent-${i}`, `Post ${i}`, at, at, at);
  const { data } = await call('/api/dash/overview', { as: 'owner' });
  assert.equal(data.postsFailed, false);
  assert.equal(data.posts.length, 151);
  assert.equal(data.posts[0].id, 'held-one', 'drafts first');
  assert.equal(data.posts[0].media.length, 1);
});

test('a posts query that fails says so, rather than that nothing waits', async () => {
  const { env, call } = await dash();
  await held(env);
  env.DB.sqlite.exec('DROP TABLE x_media');
  const { status, data } = await call('/api/dash/overview', { as: 'owner' });
  assert.equal(status, 200);
  assert.equal(data.postsFailed, true);
  assert.deepEqual(data.posts, []);
});

test('approving a held reply: edit the words, take a picture off, send', async (t) => {
  const { call, env } = await dash({ vars: X_KEYS });
  const id = await held(env, { id: 'held-two' });
  await held(env, { id: 'held-three' });

  // Another site can't act for the owner.
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', origin: 'https://evil.example', body: { text: 'x' } })).status, 403);
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { text: '  ' } })).status, 400);
  const edited = await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { text: 'Edited words' } });
  assert.equal(edited.data.post.text, 'Edited words');

  assert.equal((await call('/api/dash/media/m-held-two', { as: 'owner' })).status, 200);
  assert.equal((await call('/api/dash/media/m-held-two')).status, 404);
  const off = await call('/api/dash/media/m-held-three/delete', { method: 'POST', as: 'owner', body: {} });
  assert.equal(off.data.post.media.length, 0);
  assert.equal(env.MEDIA.kept.has('x/m-held-three'), false);

  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    asked.push({ url: String(url), init });
    assert.match(init.headers.Authorization, /^OAuth oauth_consumer_key="ck".*oauth_signature="/);
    if (String(url).endsWith('/2/media/upload')) return Response.json({ data: { id: '777' } });
    return Response.json({ data: { id: '2000', text: 'Edited words' } }, { status: 201 });
  });
  const sent = await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.post.status, 'sent');
  assert.equal(sent.data.post.x_url, 'https://x.com/VectorBench/status/2000');
  assert.equal(asked.length, 2);
  assert.equal(asked[0].init.body.get('media_category'), 'tweet_image');
  assert.deepEqual(JSON.parse(asked[1].init.body), { text: 'Edited words', media: { media_ids: ['777'] }, reply: { in_reply_to_tweet_id: '55' } });

  // Sent is final.
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} })).status, 409);
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { text: 'again' } })).status, 409);
  assert.equal((await call('/api/dash/media/m-held-two/delete', { method: 'POST', as: 'owner', body: {} })).status, 409);
  assert.equal(asked.length, 2);
});

test('a held reply or quote is posted by hand: the one-tap link opens X’s composer, and Sent records it', async () => {
  const { call, env } = await dash();
  const { handLink } = await import('../worker/dash.js');
  const h = { signingSecret: async () => 'test-secret' };
  const id = await held(env, { id: 'hand-one', text: 'which one would you ship?' });
  const link = await handLink(env, h, id);
  assert.match(link, /^https:\/\/vectorbench\.ai\/x\/post\//);
  const opened = await call(new URL(link).pathname);
  assert.equal(opened.status, 302);
  assert.equal(opened.headers.get('Location'), 'https://x.com/intent/post?text=which+one+would+you+ship%3F&in_reply_to=55');
  // Opening is recorded, but it stays a draft until the owner says it went out.
  const row = env.DB.sqlite.prepare(`SELECT status, sent_at, opened_at FROM x_posts WHERE id = ?`).get(id);
  assert.equal(row.status, 'draft');
  assert.equal(row.sent_at, null);
  assert.ok(row.opened_at);
  // Opening it again just opens X again; the first opening is the one kept.
  assert.equal((await call(new URL(link).pathname)).status, 302);
  assert.equal(env.DB.sqlite.prepare(`SELECT opened_at FROM x_posts WHERE id = ?`).get(id).opened_at, row.opened_at);
  // Not ours, or changed: the 404 page.
  assert.equal((await call('/x/post/abc.' + '0'.repeat(64))).status, 404);
  const path = new URL(link).pathname;
  assert.equal((await call(path.slice(0, -1) + (path.endsWith('0') ? '1' : '0'))).status, 404);

  // The card's Open on X records the same; only the owner can.
  const other = await held(env, { id: 'hand-two', text: 'the other one' });
  assert.equal((await call(`/api/dash/posts/${other}/opened`, { method: 'POST', body: {} })).status, 404);
  const fromCard = await call(`/api/dash/posts/${other}/opened`, { method: 'POST', as: 'owner', body: {} });
  assert.equal(fromCard.data.post.status, 'draft');
  assert.ok(fromCard.data.post.opened_at);

  // Sent: recorded as posted by hand, and off the list to approve.
  const byHand = await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: { by_hand: true } });
  assert.equal(byHand.data.post.status, 'sent');
  assert.equal(byHand.data.post.x_id, null);
  assert.ok(byHand.data.post.sent_at);
  // It never went out after all: back to approve.
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { status: 'draft' } })).data.post.status, 'draft');
});

test('a post that went out through the API can’t be brought back', async (t) => {
  const { call, env } = await dash({ vars: X_KEYS });
  const id = await held(env, { id: 'api-one', replyTo: null, sourceUrl: null });
  t.mock.method(globalThis, 'fetch', async (url) => (String(url).endsWith('/2/media/upload') ? Response.json({ data: { id: '1' } }) : Response.json({ data: { id: '9' } }, { status: 201 })));
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} })).data.post.x_id, '9');
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { status: 'draft' } })).status, 409);
});

test('a refusal from X leaves the post failed, to be fixed and sent again', async (t) => {
  const { call, env } = await dash({ vars: X_KEYS });
  const id = await held(env);
  let refuse = true;
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('/2/media/upload') ? Response.json({ data: { id: '1' } }) : refuse ? Response.json({ title: 'Forbidden', detail: 'You are not permitted to perform this action.' }, { status: 403 }) : Response.json({ data: { id: '9' } }, { status: 201 }),
  );
  const failed = await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} });
  assert.equal(failed.status, 502);
  assert.equal(failed.data.post.status, 'failed');
  assert.match(failed.data.post.error, /403.*not permitted/);
  refuse = false;
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} })).data.post.status, 'sent');
});

test('without the X keys nothing is sent; a post found on X is recorded by its link', async () => {
  const { call, env } = await dash();
  const id = await held(env);
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} })).status, 503);
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: { x_url: 'https://example.com/x' } })).status, 400);
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: { x_url: '' } })).status, 400);
  const done = await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: { x_url: 'https://x.com/VectorBench/status/123456' } });
  assert.equal(done.data.post.status, 'sent');
  assert.equal(done.data.post.x_id, '123456');
});

test('a post over the limit isn’t sent; dismissing and restoring', async (t) => {
  const { call, env } = await dash({ vars: X_KEYS });
  const fetched = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { id: '1' } }));
  const id = await held(env, { text: 'a'.repeat(281) });
  assert.equal((await call(`/api/dash/posts/${id}/send`, { method: 'POST', as: 'owner', body: {} })).status, 400);
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { status: 'dismissed' } })).data.post.status, 'dismissed');
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { status: 'draft' } })).data.post.status, 'draft');
  assert.equal((await call(`/api/dash/posts/${id}`, { method: 'POST', as: 'owner', body: { status: 'sent' } })).status, 400);
});

test('the migration that retired the news reader left no drafts of its own waiting', () => {
  const DB = openLocalD1();
  const at = new Date().toISOString();
  DB.sqlite.prepare(`INSERT INTO x_posts (id, kind, status, text, created_at, updated_at) VALUES ('n1', 'news', 'draft', 'x', ?, ?)`).run(at, at);
  // The seeded week of standings is there for Grok Bot's compare_days.
  const week = JSON.parse(DB.sqlite.prepare(`SELECT value FROM meta WHERE key = 'board:2026-11-30'`).get().value);
  assert.equal(week.votes, 5263);
  assert.ok(week.models.every((m) => typeof m.rating === 'number' && m.id));
});

test('lengths are counted as X counts them', () => {
  assert.equal(weightedLength('hello'), 5);
  assert.equal(weightedLength('see https://vectorbench.ai/leaderboard?x=1#top now'), 4 + 23 + 4);
  assert.equal(weightedLength('vectorbench.ai/arena'), 23);
  assert.equal(weightedLength('🔥'), 2);
  assert.equal(weightedLength('日本'), 4);
  assert.equal(weightedLength('gpt-6.2-sol'), 11);
});

test('requests to X are signed as OAuth 1.0a asks', async () => {
  // The worked example from X's own "Creating a signature" guide, with its parameters in the query.
  const header = await oauthHeader(
    { key: 'xvz1evFS4wEEPTGEFPHBog', secret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE' },
    'POST',
    `https://api.twitter.com/1.1/statuses/update.json?include_entities=true&status=${encodeURIComponent('Hello Ladies + Gentlemen, a signed OAuth request!')}`,
    { nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', timestamp: 1318622958 },
  );
  assert.match(header, /oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"/);
});


test('a video goes up in X’s chunked flow and waits for processing', async () => {
  const { uploadVideo } = await import('../worker/xsend.js');
  const keys = { key: 'ck', secret: 'cs', token: 'at', tokenSecret: 'as' };
  const asked = [];
  let checks = 0;
  const fetcher = async (url, init) => {
    asked.push({ url: String(url), init });
    const path = new URL(url).pathname + new URL(url).search;
    if (path === '/2/media/upload/initialize') return Response.json({ data: { id: '900' } });
    if (path === '/2/media/upload/900/append') return new Response(null, { status: 204 });
    if (path === '/2/media/upload/900/finalize') return Response.json({ data: { id: '900', processing_info: { state: 'pending', check_after_secs: 1 } } });
    if (path === '/2/media/upload?command=STATUS&media_id=900') return Response.json({ data: { id: '900', processing_info: { state: ++checks < 2 ? 'in_progress' : 'succeeded' } } });
    return new Response('unexpected', { status: 500 });
  };
  const bytes = new Uint8Array(9 * 1024 * 1024).buffer;
  const id = await uploadVideo(keys, { bytes, type: 'video/mp4' }, fetcher, async () => {});
  assert.equal(id, '900');
  assert.deepEqual(JSON.parse(asked[0].init.body), { media_type: 'video/mp4', total_bytes: 9 * 1024 * 1024, media_category: 'tweet_video' });
  const appends = asked.filter((a) => a.url.endsWith('/append'));
  assert.deepEqual(appends.map((a) => a.init.body.get('segment_index')), ['0', '1', '2']);
  assert.equal(asked.filter((a) => a.url.includes('command=STATUS')).length, 2);

  const failing = async (url) => (String(url).endsWith('/finalize') ? Response.json({ data: { processing_info: { state: 'failed', error: { message: 'bad codec' } } } }) : fetcher(url, {}));
  await assert.rejects(uploadVideo(keys, { bytes, type: 'video/mp4' }, failing, async () => {}), /bad codec/);
});
