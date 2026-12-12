// The models tracker (worker/track-models.js): ids that appear in, or leave,
// the labs' API model lists. The lists are stood in for by trimmed copies of
// what each endpoint answered on 10 Dec 2026; nothing here goes to the network.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { listSignals, runTrackers } from '../worker/signals.js';
import { check, isKnown, writesText } from '../worker/track-models.js';

const MINUTE = 60_000;
const KEYS = { TRACK_OPENAI_KEY: 'k-openai', TRACK_GEMINI_KEY: 'k-gemini', TRACK_XAI_KEY: 'k-xai' };

/** The lists as each source would answer them, by source name; a test edits them between runs. */
function world() {
  return {
    openai: ['gpt-5-2025-08-07', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-image-2.6-flare', 'text-embedding-3-large', 'whisper-1', 'gpt-realtime-2.1'],
    gemini: ['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash-tts', 'gemini-embedding-2', 'lyria-3.5'],
    xai: ['grok-4.6', 'grok-4.7', 'grok-imagine-video-1.5'],
    anthropic: ['claude-fable-5-2', 'claude-opus-5-5'],
    openrouter: [
      'openai/gpt-6.2-sol', 'anthropic/claude-fable-5.2', 'anthropic/claude-fable-5.2:batch', 'google/gemini-4-carbon', 'x-ai/grok-4.7', 'x-ai/grok-4.7:batch',
      'meta/muse-spark-1.3', 'meta-llama/llama-4-maverick', 'mistralai/mistral-large-2611', 'qwen/qwen4-max', 'deepseek/deepseek-v4', 'moonshotai/kimi-k3.1-pro',
      'z-ai/glm-5', 'minimax/minimax-m3', '~openai/gpt-sol-latest', 'amazon/ergo-1.0', 'cohere/command-b', 'nvidia/nemotron-4', 'perplexity/sonar-3', 'tencent/hunyuan-3',
      'xiaomi/mimo-2', 'liquid/lfm-3', 'upstage/solar-pro-3',
    ],
    'huggingface:openai': ['openai/privacy-filter', 'openai/gpt-oss-120b'],
    'huggingface:anthropic': [],
    'huggingface:google': ['google/magenta-realtime-3', 'google/gemma-4-31b-it'],
    'huggingface:xai-org': ['xai-org/grok-2'],
    'huggingface:meta-llama': ['meta-llama/Llama-Prompt-Guard-2-86M'],
    'huggingface:mistralai': ['mistralai/Mistral-Multimodal-Embed-1B'],
  };
}

function setup(env = KEYS) {
  const lists = world();
  const calls = [];
  const broken = {};
  const state = { now: Date.parse('2026-12-10T12:00:00Z') };
  let n = 0;
  const reply = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  const sources = [
    ['openai', 'https://api.openai.com/v1/models', (ids) => ({ object: 'list', data: ids.map((id) => ({ id, object: 'model', created: 1754075360, owned_by: 'system' })) })],
    ['xai', 'https://api.x.ai/v1/models', (ids) => ({ object: 'list', data: ids.map((id) => ({ id, created: 1773014400, object: 'model', owned_by: 'xai', aliases: [`${id}-latest`] })) })],
    ['anthropic', 'https://api.anthropic.com/v1/models', (ids) => ({ data: ids.map((id) => ({ type: 'model', id, display_name: id, created_at: '2026-10-01T00:00:00Z' })), has_more: false, first_id: ids[0], last_id: ids.at(-1) })],
    ['openrouter', 'https://openrouter.ai/api/v1/models', (ids) => ({ data: ids.map((id) => ({ id, canonical_slug: id, name: id, created: 1754075360, context_length: 400000, pricing: {} })) })],
  ];
  const fetcher = async (url, init) => {
    url = String(url);
    calls.push({ url, headers: init?.headers ?? {} });
    assert.ok(init?.signal, 'every request has a timeout');
    const name =
      sources.find(([, at]) => url.startsWith(at))?.[0] ??
      (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models') ? 'gemini' : null) ??
      (url.startsWith('https://huggingface.co/api/models?author=') ? `huggingface:${new URL(url).searchParams.get('author')}` : null);
    assert.ok(name, `an unexpected request: ${url}`);
    if (broken[name]) return broken[name]();
    const ids = lists[name];
    if (name === 'gemini') {
      // Two pages, as the real list pages: the second is asked for with the first's token.
      const page = new URL(url).searchParams.get('pageToken');
      const half = Math.ceil(ids.length / 2);
      const models = (page ? ids.slice(half) : ids.slice(0, half)).map((id) => ({ name: `models/${id}`, version: '001', displayName: id, supportedGenerationMethods: ['generateContent'] }));
      return reply(page ? { models } : { models, nextPageToken: 'page-2' });
    }
    if (name.startsWith('huggingface:')) return reply(ids.map((id) => ({ _id: '6afd807edf50a30dd18ca7da', id, modelId: id, likes: 1, private: false, downloads: 10, tags: [], createdAt: '2026-11-18T10:39:58.000Z' })));
    return reply(sources.find(([one]) => one === name)[2](ids));
  };
  const db = openLocalD1();
  const h = { fetcher, newId: () => `s${String(++n).padStart(4, '0')}` };
  const all = { ...env, DB: db };
  return {
    lists,
    calls,
    broken,
    db,
    /** One cron run, `minutes` after the last. Returns what runTrackers does. */
    run: async (minutes = 2) => {
      state.now += minutes * MINUTE;
      calls.length = 0;
      return runTrackers(all, h, { models: (e, t) => check(e, t, state.now) });
    },
    rows: () => db.sqlite.prepare(`SELECT kind, lab, subject, ref, url, data, sighting, confirmed_at FROM signals ORDER BY id`).all().map((row) => ({ ...row, data: JSON.parse(row.data), confirmed: Boolean(row.confirmed_at) })),
    heard: async () => (await listSignals(all, { since: '2026-01-01' })).signals.map((s) => `${s.kind} ${s.subject}`),
    note: (key) => JSON.parse(db.sqlite.prepare(`SELECT value FROM signal_state WHERE key = ?`).get(`models:${key}`)?.value ?? 'null'),
    asked: (part) => calls.filter((call) => call.url.includes(part)).length,
  };
}

test('ids are told apart by what they do, and by whether the benchmark knows them', () => {
  for (const id of ['gpt-6.3-sol', 'grok-5', 'gemini-4-neon', 'claude-opus-5-5', 'meta-llama/llama-4-maverick', 'gpt-5.3-codex', 'o3-pro']) assert.ok(writesText(id), id);
  for (const id of ['text-embedding-3-large', 'gpt-4o-mini-tts', 'whisper-1', 'gpt-image-2.6-flare', 'grok-imagine-video-1.5', 'omni-moderation-latest', 'gpt-realtime-2.1', 'gemini-4-live', 'gpt-live-1.1', 'gpt-4o-transcribe', 'lyria-3.5', 'gemini-nano-banana-3', 'gpt-audio-mini']) {
    assert.ok(!writesText(id), id);
  }
  assert.ok(isKnown('gpt-6.2-sol'));
  assert.ok(isKnown('gpt-6.2-sol-2026-11-20'));
  assert.ok(isKnown('anthropic/claude-fable-5.2:batch'));
  assert.ok(isKnown('x-ai/grok-4.7'));
  assert.ok(!isKnown('gpt-6.3-sol'));
  assert.ok(!isKnown('grok-build-0.1'));
});

test('the first look records each list and says nothing; a source without a key is left alone', async () => {
  const w = setup();
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.deepEqual(w.rows(), []);
  assert.equal(w.asked('api.anthropic.com'), 0);
  assert.equal(w.asked('generativelanguage'), 2);
  assert.equal(w.asked('huggingface.co'), 6);
  assert.ok(w.calls.length <= 24);
  assert.equal(w.calls.find((c) => c.url.includes('api.openai.com')).headers.Authorization, 'Bearer k-openai');
  assert.equal(w.calls.find((c) => c.url.includes('generativelanguage')).headers['x-goog-api-key'], 'k-gemini');
  assert.ok(w.calls.every((c) => !c.url.includes('k-')), 'no key goes in a URL');
  assert.deepEqual(w.note('list:openai').ids, w.lists.openai);
  assert.deepEqual(w.note('list:gemini').ids, w.lists.gemini);
  // Only our labs from OpenRouter, each model once whatever its ":batch" or ":free" twins.
  assert.deepEqual(w.note('list:openrouter').ids, [
    'openai/gpt-6.2-sol', 'anthropic/claude-fable-5.2', 'google/gemini-4-carbon', 'x-ai/grok-4.7', 'meta/muse-spark-1.3', 'meta-llama/llama-4-maverick', 'mistralai/mistral-large-2611',
  ]);
  assert.deepEqual(w.note('list:huggingface:anthropic').ids, []);
  assert.equal(w.note('list:anthropic'), null);
  const health = w.note('health');
  assert.deepEqual([health.openai.ok, health.openai.n, health.gemini.n, health.xai.n, health.openrouter.n], [true, 7, 5, 3, 7]);

  // With a key, Anthropic's own list is read too.
  const a = setup({ ...KEYS, TRACK_ANTHROPIC_KEY: 'k-anthropic' });
  await a.run();
  const call = a.calls.find((c) => c.url.includes('api.anthropic.com'));
  assert.equal(call.headers['x-api-key'], 'k-anthropic');
  assert.equal(call.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(a.note('list:anthropic').ids, a.lists.anthropic);

  // And with no keys at all only the public lists are.
  const none = setup({});
  await none.run();
  assert.equal(none.calls.length, 7);
});

test('a new id is kept back, confirmed on the next poll, and not said twice', async () => {
  const w = setup();
  await w.run();
  w.lists.openai.push('gpt-6.3-sol', 'gpt-6.3-sol-2026-12-09', 'gpt-6.2-sol-2026-11-20');
  assert.deepEqual(await w.run(), { models: 1, told: 0 });
  const [row] = w.rows();
  assert.deepEqual(
    { ...row, data: { ...row.data, listed_at: null } },
    {
      kind: 'model_new',
      lab: 'OpenAI',
      subject: 'gpt-6.3-sol, gpt-6.3-sol-2026-12-09, gpt-6.2-sol-2026-11-20',
      ref: 'models:openai:new:gpt-6.2-sol-2026-11-20,gpt-6.3-sol,gpt-6.3-sol-2026-12-09',
      url: null,
      data: { ids: ['gpt-6.3-sol', 'gpt-6.3-sol-2026-12-09', 'gpt-6.2-sol-2026-11-20'], source: 'openai', text: true, listed_at: null },
      sighting: 1,
      confirmed_at: null,
      confirmed: false,
    },
  );
  assert.equal(row.data.listed_at, '2026-12-10T12:04:00.000Z');
  assert.deepEqual(await w.heard(), []);

  assert.deepEqual(await w.run(), { models: 0, told: 1 });
  assert.deepEqual(await w.heard(), ['model_new gpt-6.3-sol, gpt-6.3-sol-2026-12-09, gpt-6.2-sol-2026-11-20']);
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.equal(w.rows().length, 1);
  assert.deepEqual(w.note('list:openai').pending, []);
});

test('a model the benchmark knows is not a sighting; one that makes pictures is not text', async () => {
  const w = setup();
  await w.run();
  w.lists.openai.push('gpt-6.2-astra-2026-12-01');
  w.lists.xai.push('grok-imagine-image-3');
  w.lists.gemini.push('gemini-5-xenon');
  await w.run();
  assert.deepEqual(
    w.rows().map((row) => [row.lab, row.subject, row.sighting, row.data.text, row.data.source]),
    [
      ['OpenAI', 'gpt-6.2-astra-2026-12-01', 0, true, 'openai'],
      ['Google', 'gemini-5-xenon', 1, true, 'gemini'],
      ['xAI', 'grok-imagine-image-3', 1, false, 'xai'],
    ],
  );
});

test('an id listed and pulled straight back is withdrawn, and the bot never hears of it', async () => {
  const w = setup();
  await w.run();
  w.lists.xai.push('grok-build-0.1');
  assert.deepEqual(await w.run(), { models: 1, told: 0 });
  w.lists.xai.pop();
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.deepEqual(w.rows(), []);
  assert.deepEqual(await w.heard(), []);
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.deepEqual(w.rows(), []);
  assert.deepEqual(w.note('list:xai'), { ids: ['grok-4.6', 'grok-4.7', 'grok-imagine-video-1.5'], pending: [] });

  // Two appear and one is pulled: the one that stayed is told, alone.
  w.lists.xai.push('grok-5', 'grok-5-mini');
  await w.run();
  w.lists.xai.pop();
  assert.deepEqual(await w.run(), { models: 1, told: 1 });
  assert.deepEqual(await w.heard(), ['model_new grok-5']);
  await w.run();
  assert.deepEqual(w.rows().map((row) => [row.subject, row.confirmed]), [['grok-5', true]]);
});

test('a confirmed id that leaves is model_gone, once the next poll agrees', async () => {
  const w = setup();
  await w.run();
  w.lists.openai.push('gpt-6.3-sol');
  await w.run();
  await w.run();
  w.lists.openai.pop();
  w.lists.openai.shift();
  assert.deepEqual(await w.run(), { models: 1, told: 0 });
  assert.deepEqual(await w.run(), { models: 0, told: 1 });
  const gone = w.rows().at(-1);
  assert.deepEqual([gone.kind, gone.lab, gone.subject, gone.ref, gone.sighting, gone.confirmed], ['model_gone', 'OpenAI', 'gpt-5-2025-08-07, gpt-6.3-sol', 'models:openai:gone:gpt-5-2025-08-07,gpt-6.3-sol', 0, true]);
  assert.deepEqual(gone.data.ids, ['gpt-5-2025-08-07', 'gpt-6.3-sol']);
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.equal(w.rows().length, 2);

  // One that drops out for a single poll and is back never left.
  w.lists.xai.shift();
  assert.deepEqual(await w.run(), { models: 1, told: 0 });
  w.lists.xai.unshift('grok-4.6');
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.equal(w.rows().length, 2);
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.equal(w.rows().length, 2);
});

test('a failed or malformed answer changes nothing', async () => {
  const w = setup();
  await w.run();
  w.lists.openai.push('gpt-6.3-sol');
  await w.run();
  const before = JSON.stringify([w.note('list:openai'), w.note('list:gemini'), w.note('list:xai'), w.note('list:openrouter'), w.rows()]);
  const failures = [
    () => new Response('{"error":{"message":"Incorrect API key"}}', { status: 401 }),
    () => new Response('slow down', { status: 429 }),
    () => new Response('bad gateway', { status: 502 }),
    () => new Response('<html>maintenance</html>'),
    () => new Response('{"object":"list","data":[]}'),
    () => new Response('{"object":"list","data":[{"object":"model"}]}'),
    () => new Response('{"models":"soon"}'),
    () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
  ];
  for (const failure of failures) {
    for (const name of ['openai', 'gemini', 'xai', 'openrouter']) w.broken[name] = failure;
    assert.deepEqual(await w.run(6), { models: 0, told: 0 });
    assert.equal(JSON.stringify([w.note('list:openai'), w.note('list:gemini'), w.note('list:xai'), w.note('list:openrouter'), w.rows()]), before);
    assert.equal(w.note('health').openai.ok, false);
    assert.equal(w.note('health').openai.n, 8);
  }
  assert.match(w.note('health').openai.error, /timed out/);

  // A list that comes back with most of itself missing is a broken answer too…
  for (const name of Object.keys(w.broken)) delete w.broken[name];
  const full = [...w.lists.openai];
  w.lists.openai.splice(0, 6);
  assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.match(w.note('health').openai.error, /lost 6 of 8/);
  assert.deepEqual(w.note('list:openai').ids, full);
  // …and when it is whole again the id that was waiting is confirmed as if nothing happened.
  w.lists.openai.splice(0, 0, ...full.slice(0, 6));
  assert.deepEqual(await w.run(), { models: 0, told: 1 });
  assert.deepEqual(await w.heard(), ['model_new gpt-6.3-sol']);

  // Three polls that agree make it the list, with nothing said.
  w.lists.openai.splice(0, 6);
  for (let i = 0; i < 3; i++) assert.deepEqual(await w.run(), { models: 0, told: 0 });
  assert.deepEqual(w.note('list:openai'), { ids: w.lists.openai, pending: [] });
  assert.equal(w.note('health').openai.ok, true);
  assert.equal(w.rows().length, 1);
});

test('each source is asked on its own cadence', async () => {
  const w = setup();
  const seen = [];
  for (let i = 0; i < 11; i++) {
    await w.run();
    seen.push([w.asked('api.openai.com'), w.asked('api.x.ai'), w.asked('openrouter.ai'), w.asked('huggingface.co')]);
  }
  assert.deepEqual(seen.map((s) => s[0]), Array(11).fill(1));
  assert.deepEqual(seen.map((s) => s[1]), Array(11).fill(1));
  // Minutes 0 to 20: OpenRouter every 6, Hugging Face (six orgs) every 10.
  assert.deepEqual(seen.map((s) => s[2]), [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
  assert.deepEqual(seen.map((s) => s[3]), [6, 0, 0, 0, 0, 6, 0, 0, 0, 0, 6]);
  // A new id on a slow source waits for that source's next poll to be confirmed.
  const o = setup({});
  await o.run();
  o.lists.openrouter.push('mistralai/mistral-large-3');
  assert.deepEqual(await o.run(6), { models: 1, told: 0 });
  assert.deepEqual(await o.run(2), { models: 0, told: 0 });
  assert.deepEqual(await o.run(4), { models: 0, told: 1 });
  assert.deepEqual(o.rows().map((row) => [row.lab, row.subject, row.url, row.data.source]), [['Mistral', 'mistralai/mistral-large-3', 'https://openrouter.ai/mistralai/mistral-large-3', 'openrouter']]);
});

test('other labs’ ids on OpenRouter and Hugging Face are ignored', async () => {
  const w = setup({});
  await w.run();
  w.lists.openrouter.push('moonshotai/kimi-k4', 'qwen/qwen5-max', 'deepseek/deepseek-v5', 'z-ai/glm-6', 'minimax/minimax-m4', '~anthropic/claude-mythos-latest', 'amazon/ergo-2', 'anthropic/claude-opus-6', 'meta/muse-spark-2');
  // Hugging Face answers for the org asked; anything else in its answer isn't that lab's.
  w.lists['huggingface:google'].unshift('Qwen/Qwen5-72B', 'google/gemma-5-9b-it');
  await w.run(10);
  assert.deepEqual(
    w.rows().map((row) => [row.lab, row.subject, row.data.source, row.url]),
    [
      ['Anthropic', 'anthropic/claude-opus-6', 'openrouter', 'https://openrouter.ai/anthropic/claude-opus-6'],
      ['Meta', 'meta/muse-spark-2', 'openrouter', 'https://openrouter.ai/meta/muse-spark-2'],
      ['Google', 'google/gemma-5-9b-it', 'huggingface', 'https://huggingface.co/google/gemma-5-9b-it'],
    ],
  );
  assert.ok(!JSON.stringify([w.rows(), w.note('list:openrouter'), w.note('list:huggingface:google')]).match(/kimi|qwen|deepseek|glm|minimax/i));
  await w.run(10);
  assert.equal((await w.heard()).length, 3);

  // Hugging Face only shows the newest: one sliding out of view hasn't gone.
  w.lists['huggingface:google'] = ['google/gemma-5-27b-it'];
  await w.run(10);
  await w.run(10);
  assert.deepEqual((await w.heard()).filter((s) => s.startsWith('model_gone')), []);
  assert.equal((await w.heard())[0], 'model_new google/gemma-5-27b-it');
  w.lists['huggingface:google'] = ['google/gemma-5-27b-it', 'google/gemma-5-9b-it', 'google/gemma-4-31b-it'];
  await w.run(10);
  assert.equal(w.rows().length, 4);
});

test('the same model on a second source is not reported again', async () => {
  const w = setup();
  await w.run();
  // xAI lists it; OpenRouter has it at its next poll, and six minutes on.
  w.lists.xai.push('grok-5');
  assert.deepEqual(await w.run(), { models: 1, told: 0 });
  w.lists.openrouter.push('x-ai/grok-5', 'x-ai/grok-5:batch');
  assert.deepEqual(await w.run(4), { models: 0, told: 1 });
  assert.deepEqual(await w.run(6), { models: 0, told: 0 });
  assert.deepEqual(w.rows().map((row) => row.ref), ['models:xai:new:grok-5']);
  assert.ok(w.note('list:openrouter').ids.includes('x-ai/grok-5'));

  // Both in the same run: the lab's own list is the one that says it.
  w.lists.openai.push('gpt-6.3-sol-2026-12-09');
  w.lists.openrouter.push('openai/gpt-6.3-sol');
  assert.deepEqual(await w.run(6), { models: 1, told: 0 });
  assert.equal(w.rows().at(-1).ref, 'models:openai:new:gpt-6.3-sol-2026-12-09');

  // OpenRouter catching up with a model the lab's list has had all along isn't news, nor is dropping one it still has.
  w.lists.openrouter.push('google/gemini-4-hydrogen');
  w.lists.openrouter.splice(w.lists.openrouter.indexOf('openai/gpt-6.2-sol'), 1);
  assert.deepEqual(await w.run(6), { models: 0, told: 1 });
  assert.deepEqual(await w.run(6), { models: 0, told: 0 });
  assert.equal(w.rows().length, 2);

  // After a week it is news again from elsewhere: a model that left the lab's list long ago, new on OpenRouter.
  w.lists.xai.pop();
  await w.run(6);
  await w.run(6);
  assert.equal(w.rows().at(-1).ref, 'models:xai:gone:grok-5');
  w.lists.openrouter = w.lists.openrouter.filter((id) => !id.startsWith('x-ai/grok-5'));
  await w.run(6);
  await w.run(6);
  assert.equal(w.rows().length, 3, 'gone from the second source within the week: said once');
  w.lists.openrouter.push('x-ai/grok-5');
  await w.run(8 * 24 * 60);
  assert.equal(w.rows().at(-1).ref, 'models:openrouter:new:x-ai/grok-5');
});
