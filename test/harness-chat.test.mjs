import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { open } from '../harness/adapters/chat.mjs';
import { tool } from '../harness/request.mjs';
import { ProviderError } from '../src/model-apis.js';

const URL_ = 'https://openrouter.ai/api/v1/chat/completions';
const realFetch = globalThis.fetch;
let calls = [];

/** Answers every fetch with the next canned response and records the request. */
function stub(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    const { status = 200, body, chunks } = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (chunks) return new Response(stream(chunks), { status, headers: { 'content-type': 'text/event-stream' } });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
  };
}

/** A server-sent event stream of these chunks, cut mid-event to prove the reader reassembles it. */
function stream(chunks) {
  const bytes = new TextEncoder().encode(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n');
  const cut = Math.floor(bytes.length / 2) + 1;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    },
  });
}

const chunk = (delta, extra = {}) => ({ id: 'gen-1', model: 'meta/muse-spark-1.3', provider: 'Meta', choices: [{ index: 0, delta, finish_reason: null }], ...extra });
const last = (reason, usage) => ({ id: 'gen-1', model: 'meta/muse-spark-1.3', provider: 'Meta', choices: [{ index: 0, delta: { content: '' }, finish_reason: reason }], ...(usage && { usage }) });

const USAGE = { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens_details: { reasoning_tokens: 150 }, cost: 0.0123 };

/** A reply: two calls by index, arguments in pieces, reasoning in fragments. */
const callsReply = () => [
  chunk({ role: 'assistant', content: 'Looking', reasoning: 'hm', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'think ' }] }),
  chunk({ content: ' now.', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'more' }] }),
  chunk({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'bash', arguments: '' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: '{"comm' } }] }),
  chunk({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'bash', arguments: '{"command":' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: 'and":"ls"}' } }] }),
  chunk({ tool_calls: [{ index: 1, function: { arguments: '"pwd"}' } }] }),
  last('tool_calls', USAGE),
];

const options = (extra = {}) => ({ url: URL_, headers: { Authorization: 'Bearer k' }, model: 'moonshotai/kimi-k3.1-pro', effort: 'max', maxOutputTokens: 5000, text: 'Draw.', tool, retries: 0, ...extra });

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('the first request is the plain run\'s body with the tool, streamed, the pin merged, no system message', async () => {
  stub({ chunks: [chunk({ content: 'done' }), last('stop', USAGE)] });
  const conversation = open(options({ extraBody: { provider: { only: ['moonshotai/mxfp4'], allow_fallbacks: false } } }));
  await conversation.ask();
  const { body, url } = calls[0];
  assert.equal(url, URL_);
  assert.equal(body.model, 'moonshotai/kimi-k3.1-pro');
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, 5000);
  assert.deepEqual(body.reasoning, { effort: 'max' });
  assert.deepEqual(body.provider, { only: ['moonshotai/mxfp4'], allow_fallbacks: false });
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Draw.' }]);
  assert.deepEqual(body.tools, [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }]);
  assert.equal('tool_choice' in body, false);
});

test('a streamed reply assembles two calls by index, the text and the reasoning', async () => {
  stub({ chunks: callsReply() });
  const turn = await open(options()).ask();
  assert.equal(turn.ended, 'calls');
  assert.deepEqual(turn.calls, [{ id: 'call_a', command: 'ls' }, { id: 'call_b', command: 'pwd' }]);
  assert.equal(turn.text, 'Looking now.');
  assert.equal(turn.id, 'gen-1');
  assert.equal(turn.servedModel, 'meta/muse-spark-1.3');
  assert.equal(turn.raw.provider, 'Meta');
  assert.equal(turn.raw.finish_reason, 'tool_calls');
  assert.deepEqual(turn.raw.usage, USAGE);
  assert.deepEqual(turn.raw.message.reasoning_details, [{ type: 'reasoning.text', index: 0, text: 'think more' }]);
});

test('usage maps tokens and the reported dollars; no cost is left out', async () => {
  stub({ chunks: callsReply() }, { chunks: [chunk({ content: 'x' }), last('stop', { prompt_tokens: 5, completion_tokens: 2 })] });
  const conversation = open(options());
  const first = await conversation.ask();
  assert.deepEqual(first.usage, { input: 1000, output: 200, cached: 600, reasoning: 150, cost: 0.0123 });
  conversation.answer([{ id: 'call_a', text: 'a', images: [] }, { id: 'call_b', text: 'b', images: [] }]);
  const second = await conversation.ask();
  assert.deepEqual(second.usage, { input: 5, output: 2, cached: 0, reasoning: 0 });
});

test('the follow-up carries the assistant message with its calls and reasoning, tool messages in order, then the images in one user message', async () => {
  stub({ chunks: callsReply() }, { chunks: [chunk({ content: 'ok' }), last('stop')] });
  const conversation = open(options());
  await conversation.ask();
  conversation.answer([
    { id: 'call_a', text: 'exit code 0\nfiles', images: [{ mime: 'image/png', data: 'AAAA' }, { mime: 'image/jpeg', data: 'BBBB' }] },
    { id: 'call_b', text: 'exit code 0\n/work', images: [] },
  ]);
  await conversation.ask();
  const sent = calls[1].body.messages;
  assert.equal(sent.length, 5);
  assert.deepEqual(sent[0], { role: 'user', content: 'Draw.' });
  assert.deepEqual(sent[1], {
    role: 'assistant',
    content: 'Looking now.',
    tool_calls: [
      { id: 'call_a', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } },
      { id: 'call_b', type: 'function', function: { name: 'bash', arguments: '{"command":"pwd"}' } },
    ],
    reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'think more' }],
  });
  assert.deepEqual(sent[2], { role: 'tool', tool_call_id: 'call_a', content: 'exit code 0\nfiles' });
  assert.deepEqual(sent[3], { role: 'tool', tool_call_id: 'call_b', content: 'exit code 0\n/work' });
  assert.equal(sent[4].role, 'user');
  assert.deepEqual(sent[4].content, [
    { type: 'text', text: 'The images from command 1 of 2:' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' } },
  ]);
});

test('no images means no user message after the tool messages; say() adds a plain user message', async () => {
  stub({ chunks: callsReply() }, { chunks: [chunk({ content: 'ok' }), last('stop')] });
  const conversation = open(options());
  await conversation.ask();
  conversation.answer([{ id: 'call_a', text: 'a', images: [] }, { id: 'call_b', text: 'b', images: [] }]);
  conversation.say('Use the tool.');
  await conversation.ask();
  assert.deepEqual(calls[1].body.messages.slice(-3).map((m) => m.role), ['tool', 'tool', 'user']);
  assert.equal(calls[1].body.messages.at(-1).content, 'Use the tool.');
});

test('an encrypted reasoning item goes back whole', async () => {
  const item = { type: 'reasoning.encrypted', id: 'rs_1', format: 'google-vertex-responses-v1', index: 0, data: 'ENC' };
  stub(
    { chunks: [chunk({ reasoning_details: [item] }), chunk({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'bash', arguments: '{"command":"x"}' } }] }), last('tool_calls')] },
    { chunks: [chunk({ content: 'ok' }), last('stop')] },
  );
  const conversation = open(options());
  await conversation.ask();
  conversation.answer([{ id: 'c1', text: 't', images: [] }]);
  await conversation.ask();
  assert.deepEqual(calls[1].body.messages[1].reasoning_details, [item]);
  assert.equal(calls[1].body.messages[1].content, null);
});

test('finish reasons map to ended', async () => {
  const cases = [
    [[chunk({ content: 'hi' }), last('stop')], 'complete'],
    [[chunk({ content: 'hi' }), last('content_filter')], 'refused'],
    [[chunk({ content: 'hi' }), last('length')], 'truncated'],
    [[chunk({ content: 'cut off mid-sentence' })], 'truncated'],
  ];
  for (const [chunks, ended] of cases) {
    stub({ chunks });
    assert.equal((await open(options()).ask()).ended, ended);
  }
});

test('a stream with nothing in it, or half a call and no finish, is a ProviderError', async () => {
  stub({ chunks: [chunk({ role: 'assistant' })] });
  await assert.rejects(open(options()).ask(), ProviderError);
  stub({ chunks: [chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'bash', arguments: '{"comm' } }] })] });
  await assert.rejects(open(options()).ask(), ProviderError);
});

test('an error inside the stream throws, and the next ask() starts from the same history', async () => {
  stub(
    { chunks: [chunk({ content: 'partial' }), { error: { code: 502, message: 'upstream died' } }] },
    { chunks: [chunk({ content: 'fine' }), last('stop')] },
  );
  const conversation = open(options());
  await assert.rejects(conversation.ask(), ProviderError);
  const turn = await conversation.ask();
  assert.equal(turn.text, 'fine');
  assert.deepEqual(calls[1].body.messages, [{ role: 'user', content: 'Draw.' }]);
  stub({ chunks: [{ ...last('error'), choices: [{ index: 0, delta: {}, finish_reason: 'error' }] }] });
  await assert.rejects(open(options()).ask(), ProviderError);
});

test('an error answered with an HTTP status throws a ProviderError', async () => {
  stub({ status: 400, body: { error: { message: 'bad' } } });
  await assert.rejects(open(options()).ask(), ProviderError);
});

test('calls that cannot be read become errors, still get their tool message, and are kept as valid JSON', async () => {
  stub(
    {
      chunks: [
        chunk({ tool_calls: [{ index: 0, id: 'bad1', function: { name: 'bash', arguments: '{"command": "echo' } }] }),
        chunk({ tool_calls: [{ index: 1, id: 'bad2', function: { name: 'bash', arguments: '{"cmd":"ls"}' } }] }),
        chunk({ tool_calls: [{ index: 2, id: 'bad3', function: { name: 'bash', arguments: '[1]' } }] }),
        last('length'),
      ],
    },
    { chunks: [chunk({ content: 'ok' }), last('stop')] },
  );
  const conversation = open(options());
  const turn = await conversation.ask();
  assert.equal(turn.ended, 'calls');
  assert.deepEqual(turn.calls.map((c) => c.id), ['bad1', 'bad2', 'bad3']);
  for (const call of turn.calls) {
    assert.equal(typeof call.error, 'string');
    assert.equal('command' in call, false);
  }
  conversation.answer(turn.calls.map((c) => ({ id: c.id, text: c.error, images: [] })));
  await conversation.ask();
  const sent = calls[1].body.messages;
  assert.deepEqual(sent[1].tool_calls.map((c) => c.function.arguments), ['{}', '{"cmd":"ls"}', '{}']);
  assert.deepEqual(sent.slice(2).map((m) => m.tool_call_id), ['bad1', 'bad2', 'bad3']);
});

test('a server that ignores stream and answers with one JSON body is read too', async () => {
  stub({ body: { id: 'g', model: 'm', choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } }] }, finish_reason: 'tool_calls' }], usage: USAGE } });
  const turn = await open(options()).ask();
  assert.deepEqual(turn.calls, [{ id: 'c', command: 'ls' }]);
  assert.equal(turn.usage.cost, 0.0123);
});
