// The trackers' shared half (worker/signals.js): keeping what they notice,
// telling Grok Bot, the bot's `signals` tool, and the hold on posts that name
// a model the lab hasn't announced (worker/bot.js). X and the webhook are stood in for.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { expireReplies } from '../worker/bot.js';
import { TRACK_CRON, announce, listSignals, namesModel, officialLinked, recordSignals, runTrackers, sightingNamed, stems, tellBot } from '../worker/signals.js';

const SITE = 'https://vectorbench.ai';
const TOKEN = 'bot-token-0123456789abcdef0123456789abcdef';
let copies = 0;

function helpers() {
  const calls = [];
  let n = 0;
  let answer = () => new Response('ok');
  return {
    calls,
    answerWith: (fn) => void (answer = fn),
    newId: () => `s${String(++n).padStart(4, '0')}`,
    fetcher: async (url, init) => (calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers }), answer(url)),
  };
}

const sighting = (ids, more = {}) => ({ kind: 'model_new', lab: 'OpenAI', subject: ids.join(', '), ref: `openai:${ids.join(',')}`, data: { ids, text: true }, sighting: true, ...more });

test('a model id goes by its name without a date or stage, and no shorter', () => {
  assert.deepEqual(stems('models/GPT-6.3-sol-preview-2026-12-09'), ['gpt-6.3-sol-preview-2026-12-09', 'gpt-6.3-sol-preview', 'gpt-6.3-sol']);
  assert.deepEqual(stems('grok-5'), ['grok-5']);
  assert.ok(namesModel('GPT-6.3 Sol has appeared on the API', 'gpt-6.3-sol-2026-12-09'));
  assert.ok(namesModel('gpt-6.3-sol showed up today', 'gpt-6.3-sol'));
  assert.ok(namesModel('New id: openai/gpt6.3sol.', 'gpt-6.3-sol'));
  assert.ok(namesModel('Grok 5 is in the list', 'grok-5'));
  assert.ok(!namesModel('Grok 5.1 draws a lighthouse', 'grok-5'));
  assert.ok(!namesModel('GPT-6.2 Astra leads', 'gpt-6'));
  assert.ok(!namesModel('GPT-6.3 Solar', 'gpt-6.3-sol'));
  assert.ok(!namesModel('nothing about it', 'gpt-6.3-sol'));
});

test('rows are kept once per ref; a bad row is dropped', async () => {
  const env = { DB: openLocalD1() };
  const h = helpers();
  assert.equal(await recordSignals(env, h, 'models', [sighting(['gpt-6.3-sol']), { kind: 'nope', lab: 'X', subject: 'y', ref: 'z' }, { kind: 'model_new', lab: 'X' }]), 1);
  assert.equal(await recordSignals(env, h, 'models', [sighting(['gpt-6.3-sol'])]), 0);
  // The same key from the other tracker is its own row; a link that isn't https is left off.
  assert.equal(await recordSignals(env, h, 'news', [{ kind: 'announcement', lab: 'OpenAI', subject: 'Introducing GPT-6.3', ref: 'openai:gpt-6.3-sol', url: 'http://plain.example/x' }]), 1);
  const rows = env.DB.sqlite.prepare(`SELECT tracker, ref, sighting, url, confirmed_at FROM signals ORDER BY id`).all().map((row) => ({ ...row }));
  assert.deepEqual(rows.map((row) => [row.tracker, row.ref, row.sighting, row.url]), [
    ['models', 'models:openai:gpt-6.3-sol', 1, null],
    ['news', 'news:openai:gpt-6.3-sol', 0, null],
  ]);
  assert.ok(rows.every((row) => row.confirmed_at));
});

test('the bot is told once through its webhook; a webhook that fails is tried again', async () => {
  const env = { DB: openLocalD1(), GROK_WEBHOOK_URL: 'https://hooks.example/run', GROK_WEBHOOK_KEY: 'k' };
  const h = helpers();
  await recordSignals(env, h, 'models', [sighting(['gpt-6.3-sol']), sighting(['grok-5'], { lab: 'xAI', confirmed: false })]);
  h.answerWith(() => new Response('down', { status: 500 }));
  assert.equal(await tellBot(env, h), 0);
  h.answerWith(() => new Response('ok'));
  assert.equal(await tellBot(env, h), 1);
  assert.equal(await tellBot(env, h), 0);
  assert.equal(h.calls.length, 2);
  const sent = h.calls[1];
  assert.equal(sent.url, 'https://hooks.example/run');
  assert.equal(sent.headers.Authorization, 'Bearer k');
  assert.equal(sent.body.site, SITE);
  assert.deepEqual(sent.body.signals.map((s) => [s.kind, s.lab, s.subject, s.sighting, s.ids]), [['model_new', 'OpenAI', 'gpt-6.3-sol', true, ['gpt-6.3-sol']]]);
});

test('runTrackers keeps each tracker’s rows, lets one fail alone, and hands them their own notes', async () => {
  const env = { DB: openLocalD1(), GROK_WEBHOOK_URL: 'https://hooks.example/run' };
  const h = helpers();
  const trackers = {
    models: async (_env, t) => {
      const runs = ((await t.getState('runs')) ?? 0) + 1;
      await t.setState('runs', runs);
      if (runs === 1) return [sighting(['gpt-6.3-sol'], { confirmed: false })];
      await t.confirm(['openai:gpt-6.3-sol']);
      return [sighting(['grok-5'], { lab: 'xAI', ref: 'xai:grok-5', confirmed: false })];
    },
    news: async () => {
      throw new Error('page moved');
    },
  };
  const first = await runTrackers(env, h, trackers);
  assert.deepEqual(first, { models: 1, news: { error: 'page moved' }, told: 0 });
  // Kept back until it is seen again; then the bot hears of it, and the other is withdrawn untold.
  const second = await runTrackers(env, h, trackers);
  assert.deepEqual(second, { models: 1, news: { error: 'page moved' }, told: 1 });
  assert.deepEqual(h.calls[0].body.signals.map((s) => s.subject), ['gpt-6.3-sol']);
  trackers.models = async (_env, t) => (await t.withdraw(['xai:grok-5']), []);
  await runTrackers(env, h, trackers);
  assert.deepEqual(env.DB.sqlite.prepare(`SELECT ref FROM signals`).all().map((row) => row.ref), ['models:openai:gpt-6.3-sol']);
  assert.equal(env.DB.sqlite.prepare(`SELECT value FROM signal_state WHERE key = 'models:runs'`).get().value, '2');

  // TRACK_OFF pauses a tracker.
  let ran = 0;
  assert.deepEqual(await runTrackers({ ...env, TRACK_OFF: 'models, news' }, h, { models: async () => (ran++, []), news: async () => (ran++, []) }), { told: 0 });
  assert.equal(ran, 0);
});

test('an announcement ends the sighting', async () => {
  const env = { DB: openLocalD1() };
  const h = helpers();
  await recordSignals(env, h, 'models', [sighting(['gpt-6.3-sol-2026-12-09', 'gpt-6.3-astra']), sighting(['grok-5'], { lab: 'xAI' })]);
  assert.equal(await sightingNamed(env, 'GPT-6.3 Sol is on the API'), 'gpt-6.3-sol-2026-12-09');
  assert.equal(await sightingNamed(env, 'GPT-6.2 Sol holds first'), null);
  assert.equal(await announce(env, ['gpt-6.3-sol']), 1);
  assert.equal(await sightingNamed(env, 'GPT-6.3 Sol is on the API'), null);
  assert.equal(await sightingNamed(env, 'grok-5 spotted'), 'grok-5');
  // After a week it is no longer held back.
  env.DB.sqlite.prepare(`UPDATE signals SET first_seen_at = ?`).run(new Date(Date.now() - 8 * 86400000).toISOString());
  assert.equal(await sightingNamed(env, 'grok-5 spotted'), null);
});

async function bot(t, more = {}) {
  const { default: worker } = await import(`../worker/index.js?signals=${++copies}`);
  const env = {
    DB: openLocalD1(),
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    SESSION_SECRET: 'test-secret',
    BOT_TOKEN: TOKEN,
    X_API_KEY: 'ck',
    X_API_SECRET: 'cs',
    X_ACCESS_TOKEN: 'at',
    X_ACCESS_SECRET: 'as',
    ...more,
  };
  const posted = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/2/tweets')) {
      posted.push(JSON.parse(init.body));
      return Response.json({ data: { id: String(100 + posted.length) } }, { status: 201 });
    }
    return new Response('nope', { status: 404 });
  });
  let n = 0;
  const tool = async (name, args = {}) => {
    const response = await worker.fetch(
      new Request(`${SITE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) }),
      env,
      { waitUntil() {} },
    );
    const { result } = await response.json();
    return { error: result.isError ? result.content[0].text : null, value: result.isError ? null : JSON.parse(result.content[0].text) };
  };
  return { worker, env, tool, posted };
}

test('the bot’s signals tool lists what was noticed, newest first, by tracker', async (t) => {
  const { env, tool } = await bot(t);
  const h = helpers();
  await recordSignals(env, h, 'models', [sighting(['gpt-6.3-sol']), sighting(['grok-5'], { lab: 'xAI', confirmed: false })]);
  await recordSignals(env, h, 'news', [{ kind: 'announcement', lab: 'Google', subject: 'Genie 4 is generally available', ref: 'https://ai.google.dev/changelog#12-09', url: 'https://ai.google.dev/changelog#12-09', data: { text: 'Released Genie 4.' } }]);
  const all = await tool('signals');
  assert.equal(all.error, null);
  assert.deepEqual(all.value.signals.map((s) => [s.tracker, s.kind, s.subject, s.sighting]), [
    ['news', 'announcement', 'Genie 4 is generally available', false],
    ['models', 'model_new', 'gpt-6.3-sol', true],
  ]);
  assert.equal(all.value.signals[0].url, 'https://ai.google.dev/changelog#12-09');
  assert.deepEqual((await tool('signals', { tracker: 'models' })).value.signals.map((s) => s.subject), ['gpt-6.3-sol']);
  assert.deepEqual((await tool('signals', { since: new Date(Date.now() + 60000).toISOString() })).value.signals, []);
  assert.deepEqual((await listSignals(env, { tracker: 'nope' })).signals.length, 2);
});

test('a sighting goes out at once unless sightings are held', async (t) => {
  const { env, tool, posted } = await bot(t);
  await recordSignals(env, helpers(), 'models', [sighting(['gpt-6.3-sol'])]);
  const out = await tool('post', { text: 'gpt-6.3-sol appeared in OpenAI’s model list at 14:02 UTC. No announcement yet; it may not be callable.' });
  assert.equal(out.error, null);
  assert.equal(out.value.status, 'sent');
  assert.equal(posted.length, 1);
});

test('where sightings are held, a post naming an unannounced model waits for the owner, and is dropped after 6 hours', async (t) => {
  const { env, tool, posted } = await bot(t, { BOT_HOLD_SIGHTINGS: '1' });
  await recordSignals(env, helpers(), 'models', [sighting(['gpt-6.3-sol'])]);
  const held = await tool('post', { text: 'gpt-6.3-sol appeared in OpenAI’s model list at 14:02 UTC. No announcement yet; it may not be callable.' });
  assert.equal(held.error, null);
  assert.equal(held.value.status, 'waiting_for_owner');
  assert.match(held.value.why, /a sighting of an unannounced model \(gpt-6\.3-sol\)/);
  assert.match(held.value.why, /sends it from \/dash/);
  assert.match(held.value.why, /within 6 hours/);
  assert.equal(posted.length, 0);
  const row = env.DB.sqlite.prepare(`SELECT status, source_text, reply_to, quote FROM x_posts`).get();
  assert.deepEqual({ ...row }, { status: 'draft', source_text: 'Grok Bot held this for you: a sighting of an unannounced model (gpt-6.3-sol).', reply_to: null, quote: 0 });

  // Anything else still goes out, and a held sighting takes none of the day's posts.
  assert.equal((await tool('post', { text: 'GPT-6.2 Astra holds first place.' })).value.status, 'sent');
  assert.equal(posted.length, 1);

  assert.equal(await expireReplies(env), 0);
  env.DB.sqlite.prepare(`UPDATE x_posts SET created_at = ? WHERE status = 'draft'`).run(new Date(Date.now() - 6.1 * 3_600_000).toISOString());
  assert.equal(await expireReplies(env), 1);
  assert.match(env.DB.sqlite.prepare(`SELECT error FROM x_posts WHERE status = 'dismissed'`).get().error, /within 6 hours/);

  // Once the lab announces it, posts about it go out.
  await announce(env, ['gpt-6.3-sol']);
  assert.equal((await tool('post', { text: 'GPT-6.3 Sol is out.' })).value.status, 'sent');
});

test('a summary that links the lab’s own page goes out, even when it names an unannounced model', async (t) => {
  const { env, tool, posted } = await bot(t, { BOT_HOLD_SIGHTINGS: '1', BOT_DAILY_LINKS: '5' });
  const h = helpers();
  await recordSignals(env, h, 'models', [sighting(['gpt-6.3-sol'])]);
  await recordSignals(env, h, 'news', [{ kind: 'announcement', lab: 'OpenAI', subject: 'Batch pricing for GPT-6.3 Sol', ref: 'openai-docs:batch', url: 'https://www.openai.com/docs/changelog/#2026-12-10' }]);
  assert.equal(await officialLinked(env, 'See https://openai.com/docs/changelog.'), true);
  assert.equal(await officialLinked(env, 'See https://openai.com/docs/other'), false);
  assert.equal(await officialLinked(env, 'No link at all'), false);

  const out = await tool('post', { text: 'OpenAI’s changelog lists batch pricing for GPT-6.3 Sol: half the standard rate. https://openai.com/docs/changelog#2026-12-10' });
  assert.equal(out.error, null);
  assert.equal(out.value.status, 'sent');
  assert.equal(posted.length, 1);
  // Without the lab's page, or with someone else's, the same words wait.
  assert.equal((await tool('post', { text: 'Batch pricing for GPT-6.3 Sol is half the standard rate.' })).value.status, 'waiting_for_owner');
  assert.equal((await tool('post', { text: 'GPT-6.3 Sol spotted. https://example.com/leak' })).value.status, 'waiting_for_owner');
  assert.equal(posted.length, 1);
});

test('the trackers run on their own cron, apart from the site’s other jobs', async (t) => {
  const { worker, env } = await bot(t);
  const jobs = [];
  await worker.scheduled({ cron: TRACK_CRON }, env, { waitUntil: (job) => jobs.push(job) });
  assert.equal(jobs.length, 1);
  await Promise.all(jobs);
  // The stubs notice nothing yet; the site's own jobs (the bot's first look at the standings) didn't run.
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM signals`).get().n, 0);
  assert.equal(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM meta WHERE key = 'bot_snapshot'`).get().n, 0);
});
