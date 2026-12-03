// A plain drawing we make ourselves (`npm run generate`) answers the bare
// request: the instruction as the only message, the model's top effort, and
// nothing else. No system prompt, no tools, no examples. These tests fail if
// a request grows something more, or if a route changes what is asked.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { instruction, maxOutputTokens, models, prompts, retiredModels } from '../bench.config.mjs';
import { ROUTES, providers, routeFor, timing } from '../scripts/providers.mjs';
import { authHeaders, presets } from '../src/model-apis.js';

timing.pollMs = 0;

const SVG = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const text = instruction(prompts[0].text);
const realFetch = globalThis.fetch;
let calls = [];

afterEach(() => {
  globalThis.fetch = realFetch;
});

const cap = (model) => Math.min(maxOutputTokens, model.maxOutputTokens ?? maxOutputTokens);

/**
 * The whole of a bare request, by API. Anything more is a leak. Whether the
 * answer streams is how it travels back, not what is asked, so it's left out
 * (see `asked`).
 */
const bare = {
  anthropic: (model) => ({
    model: model.model,
    max_tokens: cap(model),
    output_config: { effort: model.effort },
    messages: [{ role: 'user', content: text }],
  }),
  openai: (model) => ({
    model: model.model,
    input: text,
    max_output_tokens: cap(model),
    reasoning: { effort: model.effort },
    background: true,
    store: true,
  }),
  gemini: (model) => ({
    model: model.model,
    input: text,
    background: true,
    generation_config: { max_output_tokens: cap(model), thinking_level: model.effort },
  }),
  xai: (model) => ({
    model: model.model,
    input: [{ role: 'user', content: text }],
    max_output_tokens: cap(model),
    reasoning: { effort: model.effort },
    store: false,
  }),
  openrouter: (model) => ({
    model: model.model,
    messages: [{ role: 'user', content: text }],
    max_tokens: cap(model),
    reasoning: { effort: model.effort },
  }),
  // OpenRouter's bare request plus the one field that says who may serve it:
  // the model's maker, and nobody in its place.
  'openrouter-moonshot': (model) => ({
    model: model.model,
    messages: [{ role: 'user', content: text }],
    max_tokens: cap(model),
    reasoning: { effort: model.effort },
    provider: { only: ['moonshotai/mxfp4'], allow_fallbacks: false },
  }),
  'openrouter-alibaba': (model) => ({
    model: model.model,
    messages: [{ role: 'user', content: text }],
    max_tokens: cap(model),
    reasoning: { effort: model.effort },
    provider: { only: ['alibaba'], allow_fallbacks: false },
  }),
};

/** One server-sent event stream, as Anthropic would answer. */
const stream = (model) =>
  [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: SVG } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } },
    { type: 'message_stop' },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');

const answers = {
  anthropic: (model) => new Response(stream(model.model), { headers: { 'content-type': 'text/event-stream' } }),
  openai: (model) => Response.json({ id: 'resp_1', model: model.model, status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: SVG }] }] }),
  gemini: (model) => Response.json({ id: 'int_1', model: model.model, status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: SVG }] }] }),
  xai: (model) => Response.json({ id: 'resp_1', model: model.model, status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: SVG }] }] }),
  // Our runs ask OpenRouter for one plain answer.
  openrouter: (model) =>
    Response.json({ id: 'gen_1', model: model.model, choices: [{ index: 0, message: { content: SVG }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 50 } }),
};
answers['openrouter-moonshot'] = answers.openrouter;
answers['openrouter-alibaba'] = answers.openrouter;

// How the answer travels back, not what is asked: some adapters stream it,
// others take it in one piece.
const asked = ({ stream, ...body }) => body;

/** What `npm run generate` sends for `model`, through its route if it has one. */
async function sent(model) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? 'GET', body });
    return answers[model.via](model);
  };
  const route = routeFor(model);
  process.env[route.key] = 'test-key';
  const answer = await route.generate({ text, maxOutputTokens: cap(model), effort: model.effort });
  assert.equal(answer.text, SVG, model.id);
  return { route, body: asked(calls.find((call) => call.method === 'POST').body) };
}

test('our own runs send a lineup model the instruction and nothing else', async () => {
  for (const model of models) {
    const { route, body } = await sent(model);
    // A route may rename the model for its gateway; nothing else differs.
    assert.deepEqual(body, { ...bare[model.via](model), model: route.model }, model.id);
  }
});

// Kimi K3.1 Pro and Qwen4 Max left the lineup on 30 November 2026; the
// adapters that hold OpenRouter to their makers are still there.
test('the OpenRouter adapters held to a maker ask at the top setting, by that maker, with nothing else', async () => {
  const kimi = retiredModels.find((model) => model.id === 'kimi-k3-1-pro');
  const qwen = retiredModels.find((model) => model.id === 'qwen4-max');
  assert.deepEqual((await sent(kimi)).body, {
    model: 'moonshotai/kimi-k3.1-pro',
    messages: [{ role: 'user', content: text }],
    max_tokens: maxOutputTokens,
    reasoning: { effort: 'max' },
    provider: { only: ['moonshotai/mxfp4'], allow_fallbacks: false },
  });
  assert.deepEqual((await sent(qwen)).body, {
    model: 'qwen/qwen4-max',
    messages: [{ role: 'user', content: text }],
    max_tokens: maxOutputTokens,
    reasoning: { effort: 'xhigh' },
    provider: { only: ['alibaba'], allow_fallbacks: false },
  });
  // No preset but the pinned ones adds a field of its own.
  assert.deepEqual(presets.filter((preset) => preset.extraBody).map((preset) => preset.id), ['openrouter-moonshot', 'openrouter-alibaba']);
});

test('every route is for a lineup model that has an API of its own style', () => {
  for (const [id, route] of Object.entries(ROUTES)) {
    const model = models.find((entry) => entry.id === id);
    assert.ok(model, `${id} is not in bench.config.mjs`);
    assert.notEqual(model.via, 'anthropic', `${id}: Anthropic models are asked directly`);
    assert.deepEqual(Object.keys(route).filter((field) => !['via', 'url', 'key', 'model'].includes(field)), [], `${id}: a route is an address, a key and a model id`);
    assert.ok(route.via && route.key && new URL(route.url).protocol === 'https:', id);
  }
});

test('a route changes the address, the key and the model id, and nothing in the request', async () => {
  const before = { ...ROUTES };
  try {
    for (const model of models.filter((entry) => entry.via !== 'anthropic')) {
      const official = routeFor(model);
      const sentTo = async (route) => {
        calls = [];
        globalThis.fetch = async (url, init) => {
          const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
          calls.push({ url: String(url), method: init?.method ?? 'GET', headers: init?.headers, body });
          return answers[model.via](model);
        };
        const answer = await route.generate({ text, maxOutputTokens: cap(model), effort: model.effort });
        assert.equal(answer.text, SVG, model.id);
        return calls.find((call) => call.method === 'POST');
      };
      process.env[official.key] = 'official-key';
      const direct = await sentTo(official);

      ROUTES[model.id] = { via: 'gateway', url: 'https://gateway.example/v1/ask', key: 'GATEWAY_TEST_KEY', model: `gateway/${model.model}` };
      process.env.GATEWAY_TEST_KEY = 'gateway-key';
      const route = routeFor(model);
      assert.deepEqual([route.via, route.url, route.key, route.model], ['gateway', 'https://gateway.example/v1/ask', 'GATEWAY_TEST_KEY', `gateway/${model.model}`], model.id);
      const routed = await sentTo(route);

      // The bare request, word for word, under the gateway's name for the model.
      assert.deepEqual(asked(routed.body), { ...asked(bare[model.via](model)), model: `gateway/${model.model}` }, model.id);
      assert.deepEqual({ ...routed.body, model: model.model }, direct.body, model.id);
      // Sent to the gateway with the gateway's key, in the same header; the maker's key stays home.
      assert.equal(routed.url, 'https://gateway.example/v1/ask', model.id);
      const { auth, style } = presets.find((preset) => preset.via === model.via);
      assert.deepEqual(routed.headers, { 'Content-Type': 'application/json', ...authHeaders(auth, 'gateway-key', style) }, model.id);
      assert.ok(!JSON.stringify(routed.headers).includes('official-key'), model.id);
      // Every later call (polling, deleting the stored copy) stays on the gateway.
      for (const call of calls) assert.equal(new URL(call.url).host, 'gateway.example', model.id);
      delete ROUTES[model.id];
    }
  } finally {
    for (const id of Object.keys(ROUTES)) delete ROUTES[id];
    Object.assign(ROUTES, before);
  }
});

test('Anthropic models are never routed', () => {
  const model = models.find((entry) => entry.via === 'anthropic');
  ROUTES[model.id] = { via: 'gateway', url: 'https://gateway.example/v1/messages', key: 'GATEWAY_TEST_KEY' };
  try {
    assert.throws(() => routeFor(model), /asked directly/);
    // Claude Code in the API's place is not the model's own adapter, so no route applies.
    assert.equal(routeFor(model, 'claude-code').via, 'claude-code');
  } finally {
    delete ROUTES[model.id];
  }
});
