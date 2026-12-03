import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { open } from '../harness/adapters/responses.mjs';
import { tool } from '../harness/request.mjs';
import { ProviderError, presets, timing } from '../src/model-apis.js';

timing.pollMs = 0;

const realFetch = globalThis.fetch;
let calls = [];

/** Answers every fetch with the next canned response and records the request. */
function stub(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const { status = 200, body, sse } = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (sse) return new Response(sse(), { status, headers: { 'content-type': 'text/event-stream' } });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
  };
}

/** A server-sent event stream of these JSON events, split mid-event to prove the reader reassembles it. */
const sse = (events) => () => {
  const bytes = new TextEncoder().encode(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  const cut = Math.floor(bytes.length / 2) + 1;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    },
  });
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

const preset = (id) => presets.find((entry) => entry.id === id);
const conversation = (id, overrides = {}) => {
  const { style, auth, label, via, id: _, url, ...options } = preset(id);
  return open({ ...options, url, headers: { Authorization: 'Bearer k' }, model: 'm-1', effort: 'high', maxOutputTokens: 5000, text: 'Draw a square', tool, ...overrides });
};

const call = (id, command) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name: 'bash', arguments: JSON.stringify({ command }), status: 'completed' });
const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], status: 'completed', encrypted_content: 'ENC' };
const message = (text) => ({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const usage = { input_tokens: 1000, input_tokens_details: { cached_tokens: 800 }, output_tokens: 300, output_tokens_details: { reasoning_tokens: 250 } };
const done = (id, output, extra = {}) => ({ id, status: 'completed', model: 'm-1-served', output, usage, ...extra });

test('OpenAI: a background request with the tool, polled, chained by id, deleted at close', async () => {
  stub(
    { body: { id: 'resp_1', status: 'queued', output: [] } },
    { body: { id: 'resp_1', status: 'in_progress', output: [] } },
    { body: done('resp_1', [reasoning, call('call_1', 'ls')]) },
    { body: done('resp_2', [message('All done.')]) },
    { body: {} },
    { body: {} },
  );
  const chat = conversation('openai');
  const first = await chat.ask();

  assert.equal(calls[0].url, 'https://api.openai.com/v1/responses');
  assert.deepEqual(calls[0].body, {
    model: 'm-1',
    input: [{ role: 'user', content: 'Draw a square' }],
    max_output_tokens: 5000,
    reasoning: { effort: 'high' },
    background: true,
    store: true,
    tools: [{ type: 'function', name: 'bash', description: tool.description, parameters: tool.parameters }],
  });
  assert.deepEqual(calls.slice(1, 3).map((c) => [c.method, c.url]), [['GET', 'https://api.openai.com/v1/responses/resp_1'], ['GET', 'https://api.openai.com/v1/responses/resp_1']]);

  assert.equal(first.ended, 'calls');
  assert.deepEqual(first.calls, [{ id: 'call_1', command: 'ls' }]);
  assert.equal(first.id, 'resp_1');
  assert.equal(first.servedModel, 'm-1-served');
  assert.deepEqual(first.usage, { input: 1000, output: 300, cached: 800, reasoning: 250 });
  assert.equal(first.raw.id, 'resp_1');

  chat.answer([{ id: 'call_1', text: 'exit code 0\nfiles', images: [{ mime: 'image/png', data: 'QUJD' }] }]);
  const second = await chat.ask();
  // Only what is new, continuing from the last reply; the reasoning stays on the server.
  assert.equal(calls[3].body.previous_response_id, 'resp_1');
  assert.deepEqual(calls[3].body.input, [
    {
      type: 'function_call_output',
      call_id: 'call_1',
      output: [
        { type: 'input_text', text: 'exit code 0\nfiles' },
        { type: 'input_image', image_url: 'data:image/png;base64,QUJD' },
      ],
    },
  ]);
  assert.equal(calls[3].body.store, true);
  assert.equal(second.ended, 'complete');
  assert.equal(second.text, 'All done.');
  assert.deepEqual(second.calls, []);

  await chat.close();
  assert.deepEqual(calls.slice(4).map((c) => [c.method, c.url]).sort(), [['DELETE', 'https://api.openai.com/v1/responses/resp_1'], ['DELETE', 'https://api.openai.com/v1/responses/resp_2']]);
});

test('xAI: streamed, nothing stored, the whole conversation replayed with encrypted reasoning', async () => {
  const first = done('resp_a', [reasoning, call('call_1', 'view x.png')]);
  const second = done('resp_b', [message('Seen.')]);
  stub(
    { sse: sse([{ type: 'response.created', response: { id: 'resp_a', status: 'in_progress' } }, { type: 'response.completed', response: first }]) },
    { sse: sse([{ type: 'response.completed', response: second }]) },
  );
  const chat = conversation('xai');
  const reply = await chat.ask();

  assert.equal(calls[0].url, 'https://api.x.ai/v1/responses');
  assert.deepEqual(calls[0].body, {
    model: 'm-1',
    input: [{ role: 'user', content: 'Draw a square' }],
    max_output_tokens: 5000,
    reasoning: { effort: 'high' },
    store: false,
    stream: true,
    include: ['reasoning.encrypted_content'],
    tools: [{ type: 'function', name: 'bash', description: tool.description, parameters: tool.parameters }],
  });
  assert.deepEqual(reply.calls, [{ id: 'call_1', command: 'view x.png' }]);

  chat.answer([{ id: 'call_1', text: 'ok', images: [] }]);
  await chat.ask();
  assert.equal(calls[1].body.previous_response_id, undefined);
  assert.deepEqual(calls[1].body.input, [
    { role: 'user', content: 'Draw a square' },
    reasoning,
    call('call_1', 'view x.png'),
    { type: 'function_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'ok' }] },
  ]);
  // Nothing stored, so nothing to delete.
  await chat.close();
  assert.equal(calls.length, 2);
});

test('replayed items go back as given, minus fields that were null', async () => {
  const odd = { ...message('hm'), phase: null };
  stub({ body: done('r1', [odd]) }, { body: done('r2', [message('x')]) });
  const chat = conversation('xai', { stream: false });
  await chat.ask();
  chat.say('go on');
  await chat.ask();
  const sent = calls[1].body.input;
  assert.equal('phase' in sent[1], false);
  assert.deepEqual(sent[2], { role: 'user', content: 'go on' });
});

test('several calls get one output each, in order; unreadable arguments become errors', async () => {
  stub({ body: done('r1', [call('c1', 'ls'), { ...call('c2', ''), arguments: '{"command": "ec' }, { ...call('c3', ''), arguments: '{"cmd":"x"}' }, { ...call('c4', ''), name: 'other' }]) }, { body: done('r2', [message('x')]) });
  const chat = conversation('xai', { stream: false });
  const reply = await chat.ask();
  assert.equal(reply.ended, 'calls');
  assert.deepEqual(reply.calls[0], { id: 'c1', command: 'ls' });
  assert.match(reply.calls[1].error, /not valid JSON/);
  assert.match(reply.calls[2].error, /no "command" string/);
  assert.match(reply.calls[3].error, /no tool named "other"/);
  assert.equal(reply.calls[1].command, undefined);

  chat.answer(reply.calls.map((c) => ({ id: c.id, text: c.error ?? 'fine', images: [] })));
  await chat.ask();
  assert.deepEqual(calls[1].body.input.filter((item) => item.type === 'function_call_output').map((item) => item.call_id), ['c1', 'c2', 'c3', 'c4']);
});

test('a reply cut off at its output cap is truncated, its calls are not run and are answered next turn', async () => {
  stub(
    { body: { id: 'r1', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [reasoning, call('c1', 'cat > a <<EOF')], usage } },
    { body: done('r2', [message('x')]) },
  );
  const chat = conversation('xai', { stream: false });
  const reply = await chat.ask();
  assert.equal(reply.ended, 'truncated');
  assert.deepEqual(reply.calls, []);
  chat.say('Cut off. Try again.');
  await chat.ask();
  const input = calls[1].body.input;
  assert.deepEqual(input.slice(-2), [{ type: 'function_call_output', call_id: 'c1', output: 'Not run: the reply ended before this call could be made.' }, { role: 'user', content: 'Cut off. Try again.' }]);
});

test('a refusal, or a content filter, is refused', async () => {
  stub({ body: done('r1', [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'No.' }] }]) });
  assert.equal((await conversation('xai', { stream: false }).ask()).ended, 'refused');
  stub({ body: { id: 'r2', status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [], usage } });
  assert.equal((await conversation('xai', { stream: false }).ask()).ended, 'refused');
});

test('a failed response throws, changes nothing, and can be asked again', async () => {
  stub(
    { body: { id: 'r1', status: 'failed', error: { message: 'boom' }, output: [] } },
    { body: done('r2', [call('c1', 'ls')]) },
  );
  const chat = conversation('xai', { stream: false });
  await assert.rejects(chat.ask(), ProviderError);
  const reply = await chat.ask();
  assert.equal(reply.ended, 'calls');
  // The retry sent the same request.
  assert.deepEqual(calls[1].body, calls[0].body);
});

test('a background run that fails or is cancelled while waiting throws', async () => {
  stub({ body: { id: 'r1', status: 'queued', output: [] } }, { body: { id: 'r1', status: 'cancelled', output: [] } });
  await assert.rejects(conversation('openai').ask(), /cancelled the response/);
});

test('a dropped stream throws without touching the conversation', async () => {
  stub({ sse: sse([{ type: 'response.created', response: { id: 'r1', status: 'in_progress' } }]) }, { sse: sse([{ type: 'response.completed', response: done('r2', [message('x')]) }]) });
  const chat = conversation('xai');
  await assert.rejects(chat.ask(), /closed the stream/);
  assert.equal((await chat.ask()).ended, 'complete');
  assert.deepEqual(calls[1].body.input, [{ role: 'user', content: 'Draw a square' }]);
});

test('close deletes what was stored and never throws', async () => {
  stub({ body: done('r1', [message('x')]) }, { status: 500, body: { error: 'down' } });
  const chat = conversation('openai', { background: true });
  await chat.ask();
  await chat.close();
  assert.equal(calls.at(-1).method, 'DELETE');
});
