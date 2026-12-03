import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ProviderError, authHeaders, presets, requestBody, styles, timing } from '../src/model-apis.js';

timing.pollMs = 0;

const SVG = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const realFetch = globalThis.fetch;
let calls = [];

/** Answers every fetch with the next canned response and records the request. */
function stub(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const { status = 200, body, sse } = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (sse) return new Response(sse, { status, headers: { 'content-type': 'text/event-stream' } });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
  };
}

/** A server-sent event stream of these JSON events, split mid-event to prove the reader reassembles it. */
function sse(events, { done = false } = {}) {
  const text = events.map((event) => `event: ${event.type ?? 'message'}\ndata: ${JSON.stringify(event)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '');
  const bytes = new TextEncoder().encode(text);
  const cut = Math.floor(bytes.length / 2) + 1;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    },
  });
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const preset = (id) => presets.find((entry) => entry.id === id);

/** Calls an API with a preset's options, an address and a key. */
function ask(id, overrides = {}) {
  const { style, auth, url, ...options } = preset(id);
  const at = overrides.url ?? (url || 'https://models.example/v1/endpoint');
  return styles[style]({
    ...options,
    model: 'slug-1',
    text: 'Draw a square',
    maxOutputTokens: 1000,
    effort: 'high',
    retries: 0,
    ...overrides,
    url: at,
    headers: { ...authHeaders(overrides.auth ?? auth, 'user-key', style), ...overrides.extraHeaders },
  });
}

test('custom chat endpoint: streams, sends the key as a bearer token, uses reasoning_effort', async () => {
  stub({
    sse: sse(
      [
        { id: 'c1', model: 'served-1', choices: [{ delta: { role: 'assistant' } }] },
        { id: 'c1', choices: [{ delta: { reasoning_content: 'hmm' } }] },
        { id: 'c1', choices: [{ delta: { content: SVG.slice(0, 15) } }] },
        { id: 'c1', choices: [{ delta: { content: SVG.slice(15) }, finish_reason: 'stop' }] },
        { id: 'c1', choices: [], usage: { prompt_tokens: 7, completion_tokens: 120 } },
      ],
      { done: true },
    ),
  });
  const seen = [];
  const answer = await ask('custom-chat', { url: 'http://localhost:11434/v1/chat/completions', onStatus: (status) => seen.push(status) });
  assert.deepEqual(answer, { text: SVG, ended: 'complete', id: 'c1', servedModel: 'served-1', usage: { input: 7, output: 120 } });
  assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer user-key');
  assert.deepEqual(calls[0].body, {
    model: 'slug-1',
    messages: [{ role: 'user', content: 'Draw a square' }],
    max_tokens: 1000,
    reasoning_effort: 'high',
    stream: true,
  });
  assert.deepEqual([...new Set(seen)], ['thinking', 'writing']);
});

test('chat: a stream that stops without a finish reason is a cut-off answer; a server that ignores `stream` still works', async () => {
  stub({ sse: sse([{ id: 'c2', choices: [{ delta: { content: '<svg' } }] }]) });
  assert.equal((await ask('custom-chat')).ended, 'truncated');

  stub({ body: { id: 'c3', model: 'm', choices: [{ finish_reason: 'stop', message: { content: SVG } }] } });
  assert.equal((await ask('custom-chat')).text, SVG);

  stub({ sse: sse([{ error: { message: 'upstream died' } }]) });
  await assert.rejects(ask('custom-chat'), ProviderError);
});

test('xAI: streams its Responses answer, reads the finished response, and an error mid-stream is a failed request', async () => {
  const finished = { id: 'resp_x', model: 'grok-x', status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: SVG }] }], usage: { input_tokens: 9, output_tokens: 99 } };
  stub({
    sse: sse([
      { type: 'response.created', response: { id: 'resp_x', status: 'in_progress' } },
      { type: 'response.output_text.delta', delta: '<svg' },
      { type: 'response.completed', response: finished },
    ]),
  });
  const answer = await ask('xai');
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls[0].body.background, undefined);
  assert.equal(answer.text, SVG);
  assert.equal(answer.ended, 'complete');
  assert.equal(answer.servedModel, 'grok-x');
  assert.equal(answer.usage.output, 99);

  stub({ sse: sse([{ type: 'response.incomplete', response: { ...finished, status: 'incomplete' } }]) });
  assert.equal((await ask('xai')).ended, 'truncated');

  stub({ sse: sse([{ type: 'error', message: 'overloaded' }]) });
  await assert.rejects(ask('xai'), ProviderError);

  stub({ sse: sse([{ type: 'response.created', response: { id: 'resp_x', status: 'in_progress' } }]) });
  await assert.rejects(ask('xai'), /without an answer/);

  // A server that ignores `stream` still answers.
  stub({ body: finished });
  assert.equal((await ask('xai')).text, SVG);
});

test('settings left empty are left out, and extra fields are merged over the body', async () => {
  assert.deepEqual(requestBody('chat', { model: 'm', text: 'Hi', stream: true }), { model: 'm', messages: [{ role: 'user', content: 'Hi' }], stream: true });
  assert.deepEqual(
    requestBody('responses', { model: 'm', text: 'Hi', effort: 'max', extraBody: { reasoning: { summary: 'auto' }, store: true, service_tier: 'flex' } }),
    { model: 'm', input: 'Hi', reasoning: { effort: 'max', summary: 'auto' }, store: true, service_tier: 'flex' },
  );
});

test('Anthropic over fetch: streams, reads text and skips thinking, reports usage and the stop reason', async () => {
  stub({
    sse: sse([
      { type: 'message_start', message: { id: 'msg_1', model: 'claude-x-2026', usage: { input_tokens: 25, output_tokens: 1 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'squares have four sides' } },
      { type: 'ping' },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: SVG.slice(0, 9) } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: SVG.slice(9) } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 410 } },
      { type: 'message_stop' },
    ]),
  });
  const answer = await ask('anthropic', { effort: 'max' });
  assert.deepEqual(answer, { text: SVG, ended: 'complete', id: 'msg_1', servedModel: 'claude-x-2026', usage: { input: 25, output: 410 } });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'user-key');
  assert.ok(calls[0].headers['anthropic-version']);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.deepEqual(calls[0].body, {
    model: 'slug-1',
    max_tokens: 1000,
    output_config: { effort: 'max' },
    messages: [{ role: 'user', content: 'Draw a square' }],
    stream: true,
  });
});

test('Anthropic over fetch: refusals, cut-off answers and mid-stream errors are told apart', async () => {
  const ending = (reason) => sse([{ type: 'message_start', message: { id: 'm' } }, { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 3 } }]);
  stub({ sse: ending('refusal') });
  assert.equal((await ask('anthropic')).ended, 'refused');
  stub({ sse: ending('max_tokens') });
  assert.equal((await ask('anthropic')).ended, 'truncated');
  stub({ sse: sse([{ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]) });
  await assert.rejects(ask('anthropic'), /overloaded_error/);
});

test('background runs are checked at the status address the visitor gave', async () => {
  const done = { id: 'r 1', model: 'm', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: SVG }] }] };
  stub({ body: { id: 'r 1', status: 'queued' } }, { body: done });
  const answer = await ask('custom-responses', { background: true, statusUrl: 'https://models.example/v1/runs/{id}/status' });
  assert.equal(answer.text, SVG);
  assert.equal(calls[0].body.background, true);
  assert.deepEqual(calls.slice(1).map((c) => `${c.method} ${c.url}`), [
    'GET https://models.example/v1/runs/r%201/status',
    'DELETE https://models.example/v1/runs/r%201/status',
  ]);
});

test('cancelling stops the wait and tells the provider to stop', async () => {
  timing.pollMs = 5;
  const controller = new AbortController();
  stub({ body: { id: 'r2', status: 'in_progress' } });
  const pending = ask('openai', { signal: controller.signal, onStatus: () => controller.abort() });
  await assert.rejects(pending, (error) => error instanceof ProviderError && error.cancelled);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(`${calls.at(-1).method} ${calls.at(-1).url}`, 'POST https://api.openai.com/v1/responses/r2/cancel');
  timing.pollMs = 0;
});

test('keys go in the header each API expects, or a header the visitor names', () => {
  assert.deepEqual(authHeaders('bearer', 'k', 'chat'), { Authorization: 'Bearer k' });
  assert.deepEqual(authHeaders('x-goog-api-key', 'k', 'interactions'), { 'x-goog-api-key': 'k' });
  assert.deepEqual(authHeaders('api-key', 'k', 'chat'), { 'api-key': 'k' });
  assert.deepEqual(authHeaders('none', '', 'chat'), {});
  // Outside a browser there is no direct-browser-access header to send.
  assert.deepEqual(Object.keys(authHeaders('x-api-key', 'k', 'messages')), ['x-api-key', 'anthropic-version']);
});

test('every preset names a style that exists, and each of our own providers has one', () => {
  for (const entry of presets) assert.ok(styles[entry.style], entry.id);
  for (const via of ['anthropic', 'openai', 'gemini', 'xai', 'openrouter', 'openrouter-moonshot', 'openrouter-alibaba']) assert.ok(presets.some((entry) => entry.via === via), via);
});
