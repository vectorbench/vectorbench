// Grok Bot's MCP server (worker/bot.js): who gets in, the tools, the limits
// it is held to, and the events the cron notes. X is stood in for.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { activeSponsors, expireReplies, hasLink, mentions, noteEvents, standings } from '../worker/bot.js';
import { intentUrl } from '../worker/xsend.js';

const SITE = 'https://vectorbench.ai';
const TOKEN = 'bot-token-0123456789abcdef0123456789abcdef';
const X_KEYS = { X_API_KEY: 'ck', X_API_SECRET: 'cs', X_ACCESS_TOKEN: 'at', X_ACCESS_SECRET: 'as' };
let copies = 0;

function bucket() {
  const kept = new Map();
  return {
    kept,
    put: async (key, bytes, options) => void kept.set(key, { bytes, type: options?.httpMetadata?.contentType }),
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, arrayBuffer: async () => kept.get(key).bytes } : null),
    delete: async (key) => void kept.delete(key),
  };
}

async function bot(vars = {}) {
  const { default: worker } = await import(`../worker/index.js?bot=${++copies}`);
  const env = {
    DB: openLocalD1(),
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    MEDIA: bucket(),
    SESSION_SECRET: 'test-secret',
    BOT_TOKEN: TOKEN,
    // Most tests here post links freely; no links (the default) and the rule that keeps links
    // for releases have their own tests.
    BOT_LINKS_ANY: '1',
    BOT_DAILY_LINKS: '20',
    ...X_KEYS,
    ...vars,
  };
  let n = 0;
  async function rpc(method, params, { token = TOKEN, raw } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const body = raw ?? JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params });
    const response = await worker.fetch(new Request(`${SITE}/mcp`, { method: 'POST', headers, body }), env, { waitUntil() {} });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: response.status, data, text };
  }
  const tool = async (name, args = {}) => {
    const { data } = await rpc('tools/call', { name, arguments: args });
    const result = data.result;
    return { error: result.isError ? result.content[0].text : null, value: result.isError ? null : JSON.parse(result.content[0].text) };
  };
  return { env, rpc, tool };
}

/**
 * Stands in for X: every post gets the next id; pictures are counted. As X's API on a
 * pay-per-use plan does, it refuses a reply unless it is under one of our own posts or
 * under a post whose author mentioned or quoted us (`summoned`).
 */
function fakeX(t, { summoned = [] } = {}) {
  const posted = [];
  const ours = new Set();
  let id = 100;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = String(url);
    if (address.startsWith('https://vectorbench.ai/api/share/') || address === 'https://vectorbench.ai/og.png') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });
    if (address.endsWith('/2/media/upload')) return Response.json({ data: { id: 'm1' } });
    if (address.endsWith('/2/tweets')) {
      const body = JSON.parse(init.body);
      const under = body.reply?.in_reply_to_tweet_id;
      if (under && !ours.has(under) && !summoned.includes(under)) {
        return Response.json(
          { title: 'Forbidden', status: 403, detail: 'Reply to this conversation is not allowed because you have not been mentioned or otherwise engaged by the author of the post you are replying to.' },
          { status: 403 },
        );
      }
      posted.push(body);
      ours.add(String(++id));
      return Response.json({ data: { id: String(id) } }, { status: 201 });
    }
    return new Response('nope', { status: 404 });
  });
  return posted;
}

test('/mcp is a 404 without the bot’s key', async () => {
  const { rpc } = await bot();
  assert.equal((await rpc('tools/list', {}, { token: null })).status, 404);
  assert.equal((await rpc('tools/list', {}, { token: 'x'.repeat(40) })).status, 404);
  const off = await bot({ BOT_TOKEN: undefined });
  assert.equal((await off.rpc('tools/list')).status, 404);
});

test('initialize, notifications and tools/list', async () => {
  const { rpc } = await bot();
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'grok', version: '1' } });
  assert.equal(init.status, 200);
  assert.equal(init.data.result.protocolVersion, '2025-06-18');
  assert.ok(init.data.result.capabilities.tools);
  const note = await rpc(null, null, { raw: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(note.status, 202);
  const list = await rpc('tools/list');
  assert.deepEqual(list.data.result.tools.map((t) => t.name), ['standings', 'events', 'signals', 'drawings', 'recent_posts', 'post', 'repost', 'follow']);
  assert.equal((await rpc('nope')).data.error.code, -32601);
});

test('a post goes out, lands in x_posts as grok’s, with its pictures', async (t) => {
  const posted = fakeX(t);
  const { env, tool } = await bot();
  const { value, error } = await tool('post', { text: 'Claude Fable 5.2 takes first place 🏆 @AnthropicAI', image_urls: ['https://vectorbench.ai/api/share/card/abc123.png'] });
  assert.equal(error, null);
  assert.equal(value.status, 'sent');
  assert.equal(value.url, 'https://x.com/VectorBench/status/101');
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].media, { media_ids: ['m1'] });
  const row = env.DB.sqlite.prepare(`SELECT author, status, x_id FROM x_posts`).get();
  assert.deepEqual({ ...row }, { author: 'grok', status: 'sent', x_id: '101' });
  const recent = await tool('recent_posts');
  assert.equal(recent.value.posts[0].x_url, 'https://x.com/VectorBench/status/101');
});

test('a reply or an unknown @name waits for the owner; nothing reaches X', async (t) => {
  const posted = fakeX(t);
  const { env, tool } = await bot();
  const r = await tool('post', { text: 'Thanks for voting!', reply_to_url: 'https://x.com/someone/status/55' });
  assert.equal(r.value.status, 'waiting_for_owner');
  const m = await tool('post', { text: 'Look at this, @someone_random' });
  assert.equal(m.value.status, 'waiting_for_owner');
  assert.equal(posted.length, 0);
  const rows = env.DB.sqlite.prepare(`SELECT status, reply_to FROM x_posts ORDER BY created_at`).all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ status: 'draft', reply_to: '55' }, { status: 'draft', reply_to: null }]);
});

test('replies X refused are a standing queue: 12 wait at most, recent_posts counts them, and a dismissed one makes room', async (t) => {
  fakeX(t);
  const { env, tool } = await bot();
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    const r = await tool('post', { text: `Reply ${id}.`, reply_to_url: `https://x.com/someone${id}/status/${id}` });
    assert.equal(r.value.status, 'waiting_for_owner');
    assert.equal(r.value.replies_waiting, id);
    assert.equal(r.value.reply_queue, 10);
  }
  const thirteenth = await tool('post', { text: 'Reply 13.', reply_to_url: 'https://x.com/someone13/status/13' });
  assert.match(thirteenth.error, /12 replies already wait for the owner/);
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM x_posts WHERE reply_to IS NOT NULL`).get().n, 12);
  const recent = await tool('recent_posts');
  assert.equal(recent.value.replies_waiting, 12);
  assert.equal(recent.value.reply_queue, 10);
  // One he passed on (or that expired) makes room; a post that isn't a reply never counts.
  env.DB.sqlite.prepare(`UPDATE x_posts SET status = 'dismissed' WHERE reply_to = '1'`).run();
  assert.equal((await tool('post', { text: 'Reply 13.', reply_to_url: 'https://x.com/someone13/status/13' })).value.status, 'waiting_for_owner');
  assert.equal((await tool('post', { text: 'Look at this, @someone_random' })).value.status, 'waiting_for_owner');
  assert.equal((await tool('recent_posts')).value.replies_waiting, 12);
});

test('the day\'s held replies stop at BOT_DAILY_REPLIES, dismissed ones counted', async (t) => {
  fakeX(t);
  const { env, tool } = await bot({ BOT_DAILY_REPLIES: '3' });
  for (const id of [1, 2, 3]) assert.equal((await tool('post', { text: `Reply ${id}.`, reply_to_url: `https://x.com/someone${id}/status/${id}` })).value.status, 'waiting_for_owner');
  env.DB.sqlite.prepare(`UPDATE x_posts SET status = 'dismissed'`).run();
  assert.match((await tool('post', { text: 'Reply 4.', reply_to_url: 'https://x.com/someone4/status/4' })).error, /Today's 3 replies for the owner to post are drafted/);
});

test('one held reply waits per account, whatever the handle\'s case, and 3 under one account a day', async (t) => {
  fakeX(t);
  const { env, tool } = await bot();
  assert.equal((await tool('post', { text: 'First.', reply_to_url: 'https://x.com/simonw/status/1' })).value.status, 'waiting_for_owner');
  assert.match((await tool('post', { text: 'Second.', reply_to_url: 'https://x.com/SimonW/status/2' })).error, /already waits for the owner: one waiting per account/);
  assert.equal((await tool('post', { text: 'Another account.', reply_to_url: 'https://x.com/simon/status/3' })).value.status, 'waiting_for_owner');
  // Once he has dealt with it, another may wait under the same account, up to 3 that day.
  env.DB.sqlite.prepare(`UPDATE x_posts SET status = 'sent' WHERE reply_to = '1'`).run();
  assert.equal((await tool('post', { text: 'Second.', reply_to_url: 'https://x.com/SimonW/status/2' })).value.status, 'waiting_for_owner');
  env.DB.sqlite.prepare(`UPDATE x_posts SET status = 'dismissed' WHERE reply_to = '2'`).run();
  assert.equal((await tool('post', { text: 'Third.', reply_to_url: 'https://x.com/simonw/status/4' })).value.status, 'waiting_for_owner');
  env.DB.sqlite.prepare(`UPDATE x_posts SET status = 'dismissed' WHERE reply_to = '4'`).run();
  assert.match((await tool('post', { text: 'Fourth.', reply_to_url: 'https://x.com/simonw/status/5' })).error, /3 replies under @simonw were drafted today/);
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM x_posts`).get().n, 4);
});

test('X decides which replies go out: one under a post that addressed us is sent, apart from the posts; one it refuses waits', async (t) => {
  const posted = fakeX(t, { summoned: ['55', '57', '58'] });
  const { env, tool } = await bot({ BOT_DAILY_POSTS: '1', BOT_DAILY_ANSWERS: '2' });
  assert.equal((await tool('post', { text: 'Our one post today.' })).value.status, 'sent');
  const answer = await tool('post', { text: 'That one is Gemini 4 Neon.', reply_to_url: 'https://x.com/someone/status/55', image_urls: ['https://vectorbench.ai/og.png'] });
  assert.equal(answer.error, null);
  assert.equal(answer.value.status, 'sent');
  assert.deepEqual(posted[1].reply, { in_reply_to_tweet_id: '55' });
  assert.equal(posted[1].media, undefined, 'replies under other people go without pictures');
  // Refused: it becomes the owner's, with X's reason, and gives back the slot it took.
  const refused = await tool('post', { text: 'Nice one.', reply_to_url: 'https://x.com/other/status/56' });
  assert.equal(refused.value.status, 'waiting_for_owner');
  assert.match(refused.value.why, /refused.*not been mentioned/s);
  const row = env.DB.sqlite.prepare(`SELECT status, error, draft_text, source_text FROM x_posts WHERE reply_to = '56'`).get();
  assert.deepEqual({ ...row }, { status: 'draft', error: null, draft_text: 'Nice one.', source_text: "Grok Bot held this for you: a reply X refused (its author hasn't mentioned or quoted us)." });
  assert.equal(posted.length, 2);
  // The slot is back: the day's posts are used up, and one more reply X takes still goes out.
  assert.equal((await tool('post', { text: 'Yes, at max reasoning.', reply_to_url: 'https://x.com/third/status/57' })).value.status, 'sent');
  assert.equal(posted.length, 3);
  // Past the day's replies X takes, a reply waits for the owner without being tried.
  const late = await tool('post', { text: 'Thanks for running it.', reply_to_url: 'https://x.com/fourth/status/58' });
  assert.equal(late.value.status, 'waiting_for_owner');
  assert.equal(posted.length, 3);
  // Replies X took don't use up the day's posts: on a fresh day with room for 1, our post goes out beside them.
  env.DB.sqlite.prepare(`UPDATE meta SET value = '2000-01-01:0' WHERE key = 'bot_posts_day'`).run();
  env.DB.sqlite.prepare(`DELETE FROM x_posts WHERE reply_to IS NULL`).run();
  assert.equal((await tool('post', { text: 'A post of our own.' })).value.status, 'sent');
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(env.DB.sqlite.prepare(`SELECT value FROM meta WHERE key = 'bot_answers_day'`).get().value, `${day}:2`);
});

test('posts carry no links unless BOT_DAILY_LINKS brings some back', async (t) => {
  const posted = fakeX(t);
  const { tool } = await bot({ BOT_DAILY_LINKS: undefined });
  for (const text of ['GPT-6.3 Astra is out. https://openai.com/index/gpt-6-3-astra', 'New standings at vectorbench.ai', 'More at vectorbench.ai/leaderboard']) {
    assert.match((await tool('post', { text })).error, /no links/, text);
  }
  assert.match((await tool('post', { text: 'See vectorbench.ai', reply_to_url: 'https://x.com/someone/status/55' })).error, /no links/);
  assert.equal(posted.length, 0);
  assert.equal((await tool('post', { text: 'GPT-6.3 Astra is out, per OpenAI\'s blog.' })).value.status, 'sent');
});

test('a reply to our own sent post continues the thread', async (t) => {
  const posted = fakeX(t);
  const { tool } = await bot();
  const first = await tool('post', { text: 'Part one' });
  const second = await tool('post', { text: 'Part two', reply_to_url: first.value.url });
  assert.equal(second.value.status, 'sent');
  assert.deepEqual(posted[1].reply, { in_reply_to_tweet_id: '101' });
  const spoof = await tool('post', { text: 'Part three', reply_to_url: 'https://x.com/VectorBench/status/999' });
  assert.equal(spoof.value.status, 'waiting_for_owner');
});

test('the daily caps hold: posts, and posts with a link', async (t) => {
  const posted = fakeX(t);
  const { tool } = await bot({ BOT_DAILY_POSTS: '3', BOT_DAILY_LINKS: '1' });
  assert.equal((await tool('post', { text: 'One https://vectorbench.ai/leaderboard' })).value.status, 'sent');
  assert.match((await tool('post', { text: 'Two vectorbench.ai/arena' })).error, /posts with a link \(1\) is used up/);
  assert.equal((await tool('post', { text: 'Two, no link' })).value.status, 'sent');
  assert.equal((await tool('post', { text: 'Three' })).value.status, 'sent');
  assert.match((await tool('post', { text: 'Four' })).error, /posts are used up/);
  assert.equal(posted.length, 3);
});

test('too long, bad links and unknown models are refused before anything is written', async (t) => {
  fakeX(t);
  const { env, tool } = await bot();
  assert.match((await tool('post', { text: 'x'.repeat(281) })).error, /281 characters/);
  assert.match((await tool('post', { text: 'hi', quote_url: 'https://example.com/a' })).error, /quote_url/);
  assert.match((await tool('post', { text: 'hi', image_urls: ['http://vectorbench.ai/api/share/card/abc123.png'] })).error, /https/);
  assert.match((await tool('drawings', { model: 'nope' })).error, /No model/);
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM x_posts`).get().n, 0);
});

test('without X keys a post fails and says so', async () => {
  const { tool } = await bot({ X_API_KEY: undefined });
  assert.match((await tool('post', { text: 'hello' })).error, /keys aren’t set/);
});

test('links and mentions are spotted as X would see them', () => {
  assert.ok(hasLink('see vectorbench.ai/arena'));
  assert.ok(hasLink('https://x.com/a/status/1'));
  assert.ok(!hasLink('a 95% interval, rank 1'));
  assert.deepEqual(mentions('@OpenAI and @AnthropicAI, mail me@home.com'), ['openai', 'anthropicai']);
  assert.deepEqual(mentions('\uFF20elonmusk hi'), ['elonmusk']);
  assert.deepEqual(mentions('RT@elonmusk and rt:@Foo, RT @bar'), ['elonmusk', 'foo', 'bar']);
  assert.deepEqual(mentions('hi.\uFF20a (@b) "@c" xRT@d a_@e'), ['a', 'b', 'c']);
  assert.deepEqual(mentions('me@home.com'), []);
});

test('a batch of posts is run in order, so the daily cap holds', async (t) => {
  const posted = fakeX(t);
  const { rpc } = await bot({ BOT_DAILY_POSTS: '3' });
  const batch = Array.from({ length: 10 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'post', arguments: { text: `Post ${i}` } } }));
  const { data } = await rpc(null, null, { raw: JSON.stringify(batch) });
  assert.deepEqual(data.map((a) => a.id), batch.map((m) => m.id));
  assert.equal(data.filter((a) => !a.result.isError).length, 3);
  assert.equal(posted.length, 3);
});

test('a link is kept for a major release: a model new on a lab\'s API or on our board', async (t) => {
  const posted = fakeX(t);
  const { env, tool } = await bot({ BOT_LINKS_ANY: undefined, BOT_DAILY_LINKS: '2' });
  const refused = await tool('post', { text: 'Anthropic launched async tools.\n\nhttps://claude.com/resources/articles/async-tools' });
  assert.match(refused.error, /kept for major releases/);
  assert.match((await tool('post', { text: 'New standings at vectorbench.ai/leaderboard' })).error, /kept for major releases/);
  // Refused posts cost nothing, and the same news goes out without the link.
  assert.equal(posted.length, 0);
  assert.equal((await tool('post', { text: 'Anthropic launched async tools, per its blog.' })).value.status, 'sent');
  const at = new Date().toISOString();
  const signal = env.DB.sqlite.prepare(`INSERT INTO signals (tracker, kind, lab, subject, data, ref, sighting, first_seen_at, confirmed_at, created_at) VALUES ('models', 'model_new', ?, ?, ?, ?, 0, ?, ?, ?)`);
  signal.run('OpenAI', 'gpt-6.3-sol', JSON.stringify({ ids: ['gpt-6.3-sol-2026-12-09'], text: true }), 'models:openai:a', at, at, at);
  signal.run('OpenAI', 'gpt-6.3-voice', JSON.stringify({ ids: ['gpt-6.3-voice'], text: false }), 'models:openai:b', at, at, at);
  assert.equal((await tool('post', { text: 'GPT-6.3 Sol is out.\n\nhttps://openai.com/index/gpt-6-3-sol' })).value.status, 'sent');
  // A model that doesn't write text is not a release we post a link for, and an older model isn't new.
  assert.match((await tool('post', { text: 'GPT-6.3 Voice is out. https://openai.com/index/voice' })).error, /kept for major releases/);
  assert.match((await tool('post', { text: 'GPT-6.2 Sol still leads. vectorbench.ai' })).error, /kept for major releases/);
  // First results on our own board count too, by name or id.
  env.DB.sqlite.prepare(`INSERT INTO bot_events (id, kind, data, created_at) VALUES ('e1', 'ranked', ?, ?)`).run(JSON.stringify({ model: 'grok-5', name: 'Grok 5', provider: 'xAI', rank: 2 }), at);
  assert.equal((await tool('post', { text: 'Grok 5 has its first results: second place. vectorbench.ai/leaderboard' })).value.status, 'sent');
  // Still no more than the day's allowance.
  assert.match((await tool('post', { text: 'More on Grok 5: vectorbench.ai/models/grok-5' })).error, /posts with a link \(2\) is used up/);
  // After a week the model is no longer new.
  env.DB.sqlite.prepare(`UPDATE signals SET first_seen_at = ?`).run(new Date(Date.now() - 8 * 86400000).toISOString());
  env.DB.sqlite.prepare(`DELETE FROM x_posts`).run();
  env.DB.sqlite.prepare(`DELETE FROM meta WHERE key = 'bot_links_day'`).run();
  assert.match((await tool('post', { text: 'GPT-6.3 Sol, a week on. https://openai.com/index/gpt-6-3-sol' })).error, /kept for major releases/);
  assert.equal(posted.length, 3);
});

test('parallel requests can not pass the daily caps: the reservation is atomic', async (t) => {
  const posted = fakeX(t);
  const { env, tool } = await bot({ BOT_DAILY_POSTS: '3', BOT_DAILY_LINKS: '1' });
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => tool('post', { text: `Parallel ${i} vectorbench.ai` })));
  assert.equal(results.filter((r) => r.value?.status === 'sent').length, 1);
  assert.equal(posted.length, 1);
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(env.DB.sqlite.prepare(`SELECT value FROM meta WHERE key = 'bot_links_day'`).get().value, `${day}:1`);
  const plain = await Promise.all(Array.from({ length: 10 }, (_, i) => tool('post', { text: `Plain ${i}` })));
  assert.equal(plain.filter((r) => r.value?.status === 'sent').length, 2);
  assert.equal(posted.length, 3);
  // a stale day starts over (the count check reads x_posts, so clear it too)
  env.DB.sqlite.prepare(`DELETE FROM x_posts`).run();
  env.DB.sqlite.prepare(`UPDATE meta SET value = '2000-01-01:99' WHERE key = 'bot_posts_day'`).run();
  assert.equal((await tool('post', { text: 'Fresh day' })).error, null);
});

test('only our own share pictures are attached, without redirects, and not when oversized', async (t) => {
  fakeX(t);
  const { tool, env } = await bot({ BOT_DAILY_LINKS: '5' });
  for (const url of ['https://pics.example/card.png', 'https://vectorbench.ai/api/share/card/abc123.png?x=1', 'https://vectorbench.ai.evil.com/api/share/abc123.png', 'https://vectorbench.ai/api/share/abc.png', 'https://vectorbench.ai/api/share/card/abc123.png\n', 'https://vectorbench.ai/og.png?x=1', 'https://vectorbench.ai/public/og.png']) {
    assert.match((await tool('post', { text: 'hi', image_urls: [url] })).error, /own pictures|Not an https/, url);
  }
  assert.equal((await tool('post', { text: 'The site picture', image_urls: ['https://vectorbench.ai/og.png'] })).value.status, 'sent');
  // A post that links another site's page goes without the site's picture, so X shows that page's own preview; a drawing card stays.
  const media = (start) => env.DB.sqlite.prepare(`SELECT m.name FROM x_media m JOIN x_posts p ON p.id = m.post_id WHERE p.text LIKE ? ORDER BY m.name`).all(`${start}%`).map((row) => row.name);
  const news = (await tool('post', { text: 'Anthropic launched async tools.\n\nhttps://claude.com/resources/articles/async-tools', image_urls: ['https://vectorbench.ai/og.png'] })).value;
  assert.equal(news.status, 'sent');
  assert.deepEqual(media('Anthropic launched'), []);
  const both = await tool('post', { text: 'Gemini 4 Carbon is out. https://blog.google/gemini-4-carbon/', image_urls: ['https://vectorbench.ai/api/share/card/abc123.png', 'https://vectorbench.ai/og.png'] });
  assert.equal(both.error, null);
  assert.deepEqual(media('Gemini 4 Carbon is out'), ['abc123.png']);
  // Our own address in a post is not someone else's page.
  const ours = await tool('post', { text: 'New standings at https://vectorbench.ai/leaderboard', image_urls: ['https://vectorbench.ai/og.png'] });
  assert.equal(ours.error, null);
  assert.deepEqual(media('New standings'), ['og.png']);
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push(init);
    if (String(url).includes('big')) return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png', 'Content-Length': String(6 * 1024 * 1024) } });
    if (String(url).includes('moved')) return new Response(null, { status: 302, headers: { Location: 'https://evil.example/x.png', 'Content-Type': 'image/png' } });
    return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } });
  });
  assert.match((await tool('post', { text: 'hi', image_urls: ['https://vectorbench.ai/api/share/card/big123.png'] })).error, /over 5 MB/);
  assert.match((await tool('post', { text: 'hi', image_urls: ['https://vectorbench.ai/api/share/card/moved1.png'] })).error, /isn't a PNG/);
  assert.equal(seen[0].redirect, 'manual');
  assert.ok(seen[0].signal);
});

test('noteEvents records a first look, then joins, first ranks and a new leader, and calls the webhook', async () => {
  const DB = openLocalD1();
  const at = new Date().toISOString();
  const add = (id) => DB.sqlite.prepare(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, 'Lab', ?)`).run(id, id.toUpperCase(), at);
  add('a');
  add('b');
  let board = { votes: 100, models: [{ id: 'a', name: 'A', rank: 1, provisional: false }, { id: 'b', name: 'B', rank: null, provisional: true }] };
  const calls = [];
  let n = 0;
  const h = { leaderboard: async () => board, newId: () => `e${++n}`, fetcher: async (url, init) => (calls.push({ url, init }), new Response('ok')) };
  const env = { DB, GROK_WEBHOOK_URL: 'https://hooks.example/run', GROK_WEBHOOK_KEY: 'k' };

  assert.deepEqual(await noteEvents(env, h), []); // the first look only records
  add('c');
  board = { votes: 200, models: [{ id: 'b', name: 'B', provider: 'Lab', rank: 1, rating: 1200, provisional: false }, { id: 'a', name: 'A', rank: 2, provisional: false }] };
  const found = await noteEvents(env, h);
  assert.deepEqual(found.map((e) => e.kind), ['joined', 'ranked', 'leader']);
  assert.deepEqual(found[2].leaders, ['B']);
  assert.deepEqual(found[2].before, ['A']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer k');
  assert.equal(JSON.parse(calls[0].init.body).events.length, 3);
  assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM bot_events`).get().n, 3);
  assert.deepEqual(await noteEvents(env, h), []); // nothing new
});

test('with the SELF binding, our own pictures are fetched through it, not the network', async (t) => {
  fakeX(t);
  const asked = [];
  const { tool } = await bot({ SELF: { fetch: async (request) => (asked.push(request.url), new Response(new Uint8Array([9]), { headers: { 'Content-Type': 'image/png' } })) } });
  assert.equal((await tool('post', { text: 'Via the binding', image_urls: ['https://vectorbench.ai/og.png'] })).value.status, 'sent');
  assert.deepEqual(asked, ['https://vectorbench.ai/og.png']);
});

test('standings compares with the copy saved compare_days ago, and says when the votes were reset', async () => {
  const DB = openLocalD1();
  DB.sqlite.prepare(`DELETE FROM meta WHERE key LIKE 'board:%'`).run();
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const board = { votes: 300, models: [{ id: 'a', name: 'A', rank: 1, rating: 1100, low: 1050, high: 1150, votes: 200, provisional: false }, { id: 'b', name: 'B', rank: null, rating: 990, votes: 40, provisional: true }] };
  const h = { leaderboard: async () => board, newId: () => crypto.randomUUID(), fetcher: async () => new Response('ok') };
  const env = { DB };

  assert.equal((await standings(env, h, { compare_days: 7 })).compared_with, null);
  await noteEvents(env, h); // today's copy
  const saved = JSON.parse(DB.sqlite.prepare(`SELECT value FROM meta WHERE key = ?`).get(`board:${day(0)}`).value);
  assert.deepEqual(saved.models[0], { id: 'a', rating: 1100, low: 1050, high: 1150, rank: 1, votes: 200, provisional: false });

  const put = (key, value) => DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)`).run(key, JSON.stringify(value));
  put(`board:${day(8)}`, { votes: 100, round: '', models: [{ id: 'a', rating: 1080.4, rank: 2, votes: 120, provisional: false }] });
  put(`board:${day(60)}`, { votes: 10, round: '', models: [] });

  const plain = await standings(env, h);
  assert.equal(plain.compared_with, undefined);
  assert.deepEqual(plain.sponsors, []);
  const week = await standings(env, h, { compare_days: 7 });
  assert.deepEqual(week.compared_with, { day: day(8), votes: 100, reset: false });
  assert.deepEqual(week.models[0].change, { rating: 19.6, votes: 80, rank_then: 2 });
  assert.deepEqual(week.models[1].change, { new: true });

  // A new round of drawings: the ratings start again, so there is no change to report.
  DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('round_from', '2026-12-02T10:00:00.000Z')`).run();
  const reset = await standings(env, h, { compare_days: 7 });
  assert.equal(reset.compared_with.reset, true);
  assert.equal(reset.models[0].change, undefined);

  // Copies older than 40 days go.
  await noteEvents(env, h);
  assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM meta WHERE key = ?`).get(`board:${day(60)}`).n, 0);
});

test('sponsors are named only inside their dates', () => {
  const list = [{ name: 'Now', from: '2026-12-01', until: '2026-12-31' }, { name: 'Later', from: '2027-01-01' }, { name: 'Done', until: '2026-11-30' }, { href: 'no name' }];
  assert.deepEqual(activeSponsors(list, '2026-12-03'), ['Now']);
  assert.deepEqual(activeSponsors(undefined, '2026-12-03'), []);
});

test('a held draft emails nobody; a held reply is dismissed after 6 hours, other drafts stay', async (t) => {
  const posted = fakeX(t);
  const sent = [];
  const { env, tool } = await bot({ OWNER_EMAIL: 'owner@example.com', EMAIL: { send: async (message) => void sent.push(message) } });
  const r = await tool('post', { text: 'Its lighthouse, first answer kept.', reply_to_url: 'https://x.com/someone/status/55' });
  assert.match(r.value.why, /within 6 hours/);
  await tool('post', { text: 'Look at this, @someone_random' });
  assert.equal(sent.length, 0); // the owner manages held drafts on /dash only

  assert.equal(await expireReplies(env), 0);
  env.DB.sqlite.prepare(`UPDATE x_posts SET created_at = ?`).run(new Date(Date.now() - 6.1 * 3_600_000).toISOString());
  assert.equal(await expireReplies(env), 1);
  const rows = env.DB.sqlite.prepare(`SELECT status, reply_to, error FROM x_posts ORDER BY id`).all().map((row) => ({ ...row }));
  assert.deepEqual(rows.map((row) => row.status).sort(), ['dismissed', 'draft']);
  assert.match(rows.find((row) => row.status === 'dismissed').error, /Expired/);
  assert.equal(rows.find((row) => row.status === 'draft').reply_to, null);
  assert.equal(posted.length, 0);
});

test('a held reply keeps the post it answers and what was drafted; recent_posts shows the owner’s edit and what he passed on', async (t) => {
  const sent = [];
  const { env, tool } = await bot({ OWNER_EMAIL: 'owner@example.com', EMAIL: { send: async (message) => void sent.push(message) } });
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).startsWith('https://publish.x.com/oembed')) {
      return Response.json({ author_name: 'Some One', author_url: 'https://twitter.com/someone', html: '<blockquote><p>which model draws the best pelican?</p>&mdash; Some One <a href="#">Dec 2, 2026</a></blockquote>' });
    }
    // X refuses a reply under a post whose author hasn't addressed us.
    if (String(url).endsWith('/2/tweets')) return Response.json({ status: 403, detail: 'Reply to this conversation is not allowed.' }, { status: 403 });
    return new Response('nope', { status: 404 });
  });
  const held = await tool('post', { text: 'the one that remembers the pedals', reply_to_url: 'https://x.com/someone/status/55' });
  assert.equal(held.value.status, 'waiting_for_owner');
  const row = env.DB.sqlite.prepare(`SELECT id, under_text, draft_text FROM x_posts`).get();
  assert.equal(row.under_text, '@someone (Some One): which model draws the best pelican?');
  assert.equal(row.draft_text, 'the one that remembers the pedals');

  // The owner rewords it and sends it; a second one he dismisses.
  env.DB.sqlite.prepare(`UPDATE x_posts SET text = 'whichever one remembers the pedals', status = 'sent', sent_at = ? WHERE id = ?`).run(new Date().toISOString(), row.id);
  await tool('post', { text: 'great thread', reply_to_url: 'https://x.com/someone_else/status/56' });
  env.DB.sqlite.prepare(`UPDATE x_posts SET status = 'dismissed' WHERE text = 'great thread'`).run();
  const { posts } = (await tool('recent_posts')).value;
  const edited = posts.find((p) => p.status === 'sent');
  assert.equal(edited.drafted, 'the one that remembers the pedals');
  assert.equal(edited.text, 'whichever one remembers the pedals');
  assert.equal(edited.under, '@someone (Some One): which model draws the best pelican?');
  assert.equal(posts.find((p) => p.status === 'dismissed').text, 'great thread');
  assert.equal(posts.find((p) => p.status === 'dismissed').drafted, undefined);
});

test('a held reply whose post X won’t show is still held, without the context', async (t) => {
  fakeX(t);
  const { env, tool } = await bot();
  assert.equal((await tool('post', { text: 'nice', reply_to_url: 'https://x.com/someone/status/57' })).value.status, 'waiting_for_owner');
  assert.equal(env.DB.sqlite.prepare(`SELECT under_text FROM x_posts`).get().under_text, null);
});

test('every quote is held for the owner to post by hand, without pictures, and nobody is emailed', async (t) => {
  const posted = fakeX(t);
  const sent = [];
  const { env, tool } = await bot({ OWNER_EMAIL: 'owner@example.com', EMAIL: { send: async (message) => void sent.push(message) } });
  // Even a lab's own post: X's API on a pay-per-use plan has no quote posts.
  const q = await tool('post', { text: 'its lighthouse is better than ours', quote_url: 'https://x.com/OpenAI/status/77', image_urls: ['https://vectorbench.ai/og.png'] });
  assert.equal(q.value.status, 'waiting_for_owner');
  assert.match(q.value.why, /by hand/);
  assert.match(q.value.why, /Pictures were left off/);
  assert.equal(posted.length, 0);
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM x_media`).get().n, 0);
  await tool('post', { text: 'Look at this, @someone_random' });
  assert.equal(sent.length, 0);
});

test('reposts go out at once, at most 4 a day, never ours or twice, and don’t use up posts', async (t) => {
  const asked = [];
  let n = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = String(url);
    asked.push(`${init?.method ?? 'GET'} ${address.replace('https://api.x.com', '')}`);
    if (address.endsWith('/2/users/me')) return Response.json({ data: { id: '999', username: 'VectorBench' } });
    if (address.endsWith('/2/users/999/retweets')) return Response.json({ data: { retweeted: true } });
    if (address.endsWith('/2/tweets')) return Response.json({ data: { id: String(500 + ++n) } }, { status: 201 });
    return new Response('nope', { status: 404 });
  });
  const { env, tool } = await bot({ BOT_DAILY_POSTS: '1' });
  const first = await tool('repost', { url: 'https://x.com/OpenAI/status/11' });
  assert.deepEqual(first.value, { status: 'reposted', url: 'https://x.com/OpenAI/status/11' });
  assert.deepEqual(asked, ['GET /2/users/me', 'POST /2/users/999/retweets']);
  assert.match((await tool('repost', { url: 'https://x.com/OpenAI/status/11' })).error, /already reposted/);
  assert.match((await tool('repost', { url: 'https://x.com/VectorBench/status/12' })).error, /our own/);
  assert.match((await tool('repost', { url: 'https://example.com/x' })).error, /x\.com/);
  for (const id of [13, 14, 15]) assert.equal((await tool('repost', { url: `https://x.com/someone/status/${id}` })).value.status, 'reposted');
  assert.match((await tool('repost', { url: 'https://x.com/someone/status/16' })).error, /4 reposts are used up/);
  assert.equal(asked.filter((a) => a.endsWith('/users/me')).length, 1); // asked once, then kept
  // The day's one post is still there.
  assert.equal((await tool('post', { text: 'Our own post' })).value.status, 'sent');
  const row = env.DB.sqlite.prepare(`SELECT status, source, x_url, author FROM x_posts WHERE x_id = '11'`).get();
  assert.deepEqual({ ...row }, { status: 'sent', source: 'repost', x_url: 'https://x.com/OpenAI/status/11', author: 'grok' });
  assert.ok((await tool('recent_posts')).value.posts.some((p) => p.source_url === 'https://x.com/OpenAI/status/11'));
});

test('a refused repost says so and records nothing', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('/2/users/me') ? Response.json({ data: { id: '999' } }) : Response.json({ title: 'Forbidden', detail: 'You are not allowed to repost this.' }, { status: 403 }),
  );
  const { env, tool } = await bot();
  assert.match((await tool('repost', { url: 'https://x.com/someone/status/21' })).error, /Not reposted: X refused it \(403\)/);
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM x_posts`).get().n, 0);
});

test('follows go out at once, at most 10 a day, each account once, never ours', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = String(url).replace('https://api.x.com', '');
    asked.push(`${init?.method ?? 'GET'} ${address}`);
    if (address === '/2/users/me') return Response.json({ data: { id: '999', username: 'VectorBench' } });
    const by = address.match(/^\/2\/users\/by\/username\/(\w+)$/);
    if (by) return by[1] === 'nobody' ? Response.json({ errors: [{ detail: 'Could not find user' }] }) : Response.json({ data: { id: `u-${by[1]}`, username: by[1] } });
    if (address === '/2/users/999/following') {
      const { target_user_id } = JSON.parse(init.body);
      return Response.json({ data: target_user_id === 'u-shy' ? { following: false, pending_follow: true } : { following: true, pending_follow: false } });
    }
    return new Response('nope', { status: 404 });
  });
  const { env, tool } = await bot();
  assert.deepEqual((await tool('follow', { handle: '@btibor91', reason: 'tracks model leaks' })).value, { status: 'following', handle: 'btibor91' });
  assert.deepEqual(asked, ['GET /2/users/by/username/btibor91', 'GET /2/users/me', 'POST /2/users/999/following']);
  assert.match((await tool('follow', { handle: 'BTibor91', reason: 'again' })).error, /already follow/);
  assert.match((await tool('follow', { handle: 'VectorBench', reason: 'us' })).error, /our own/);
  assert.match((await tool('follow', { handle: 'two words', reason: 'x' })).error, /X handle/);
  assert.match((await tool('follow', { handle: 'someone' })).error, /reason/);
  assert.match((await tool('follow', { handle: 'nobody', reason: 'x' })).error, /Not followed: X has no account @nobody/);
  assert.equal((await tool('follow', { handle: 'shy', reason: 'runs a benchmark' })).value.status, 'pending');
  for (let i = 0; i < 7; i++) assert.equal((await tool('follow', { handle: `acct${i}`, reason: 'benchmarks' })).value.status, 'following');
  assert.match((await tool('follow', { handle: 'one_more', reason: 'x' })).error, /10 follows are used up/);
  const list = (await tool('follow', {})).value.following;
  assert.equal(list.length, 9);
  assert.ok(list.some((f) => f.handle === 'shy' && f.status === 'pending' && f.reason === 'runs a benchmark'));
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM x_posts`).get().n, 0);
});

test('X’s composer link opens a reply as a reply and a quote with the post’s link', () => {
  assert.equal(intentUrl({ text: ' which one? ', reply_to: '55' }), 'https://x.com/intent/post?text=which+one%3F&in_reply_to=55');
  assert.equal(intentUrl({ text: 'look', quote: true, source_url: 'https://x.com/a/status/7' }), 'https://x.com/intent/post?text=look&url=https%3A%2F%2Fx.com%2Fa%2Fstatus%2F7');
  assert.equal(intentUrl({ text: 'plain' }), 'https://x.com/intent/post?text=plain');
});

test('a failed or missing email binding never fails the draft', async (t) => {
  fakeX(t);
  const { tool } = await bot({ OWNER_EMAIL: 'owner@example.com', EMAIL: { send: async () => { throw new Error('down'); } } });
  const r = await tool('post', { text: 'Thanks!', reply_to_url: 'https://x.com/someone/status/56' });
  assert.equal(r.value.status, 'waiting_for_owner');
});

test('drawings by prompt gives every model in the arena, with a video for the ones that move; a post can carry one', async (t) => {
  const { env, tool } = await bot();
  const at = new Date().toISOString();
  const db = env.DB.sqlite;
  db.prepare(`INSERT INTO prompts (id, text, created_at) VALUES ('kite', 'A kite', ?)`).run(at);
  for (const [id, name, active] of [['helium', 'Gemini Helium', 1], ['astra', 'GPT-6.3 Astra', 1], ['gone', 'Old Model', 0]]) {
    db.prepare(`INSERT INTO models (id, name, provider, active, created_at) VALUES (?, ?, 'Lab', ?, ?)`).run(id, name, active, at);
    db.prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, source, status, created_at) VALUES (?, 'kite', ?, '<svg/>', ?, 'house', 'live', ?)`).run(`e-${id}`, id, `hash-${id}`, at);
  }
  env.MEDIA.head = async (key) => (key.includes('hash-helium') ? { size: 3 } : null);

  assert.match((await tool('drawings', {})).error, /model, a prompt or both/);
  assert.match((await tool('drawings', { prompt: 'nope' })).error, /No prompt/);
  const all = (await tool('drawings', { prompt: 'kite' })).value;
  assert.deepEqual(all.drawings.map((d) => d.name), ['GPT-6.3 Astra', 'Gemini Helium']);
  const [astra, helium] = all.drawings;
  assert.equal(astra.video, undefined);
  assert.match(helium.video, /^https:\/\/vectorbench\.ai\/api\/share\/[0-9a-z-]+\.mp4$/);
  assert.equal(helium.card, helium.video.replace('/api/share/', '/api/share/card/').replace('.mp4', '.png'));
  const own = (await tool('drawings', { model: 'helium', prompt: 'kite' })).value;
  assert.equal(own.model, 'Gemini Helium');
  assert.equal(own.drawings.length, 1);
  assert.equal(own.drawings[0].model, undefined);
  // The older schema: a prompt id given as the model.
  assert.deepEqual((await tool('drawings', { model: 'kite' })).value.drawings.map((d) => d.name), ['GPT-6.3 Astra', 'Gemini Helium']);

  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = String(url);
    calls.push(address);
    if (address.endsWith('.mp4')) return address === helium.video ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'video/mp4' } }) : new Response('no', { status: 404 });
    if (address.includes('/initialize')) return Response.json({ data: { id: 'v1' } });
    if (address.includes('/append')) return new Response(null, { status: 204 });
    if (address.includes('/finalize')) return Response.json({ data: { id: 'v1' } });
    if (address.endsWith('/2/tweets')) return Response.json({ data: { id: '900', media: JSON.parse(init.body).media } }, { status: 201 });
    return new Response('nope', { status: 404 });
  });
  assert.match((await tool('post', { text: 'Both', video_url: helium.video, image_urls: [helium.card] })).error, /not both/);
  assert.match((await tool('post', { text: 'Elsewhere', video_url: 'https://example.com/a.mp4' })).error, /own video/);
  assert.match((await tool('post', { text: 'Still', video_url: helium.video.replace(/[0-9a-z-]+\.mp4$/, 'abcdef1.mp4') })).error, /no video/);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM x_posts`).get().n, 0);
  assert.match((await tool('post', { text: 'Mixed', image_urls: [helium.video, helium.card] })).error, /goes alone|not both/);
  const sent = await tool('post', { text: 'Gemini Helium drew a kite that flies. @GoogleDeepMind', video_url: helium.video });
  assert.equal(sent.value.status, 'sent');
  // The older schema: the video as the only item of image_urls.
  assert.equal((await tool('post', { text: 'Gemini Helium drew a kite again.', image_urls: [helium.video] })).value.status, 'sent');
  assert.deepEqual(db.prepare(`SELECT type FROM x_media`).all().map((r) => r.type), ['video/mp4', 'video/mp4']);
  assert.ok(calls.some((c) => c.includes('/2/media/upload/initialize')));
});
