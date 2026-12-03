import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { open } from '../harness/adapters/messages.mjs';
import { tool } from '../harness/request.mjs';
import { ProviderError } from '../src/model-apis.js';

const URL_ = 'https://api.anthropic.com/v1/messages';
const CACHE = { type: 'ephemeral' };
const realFetch = globalThis.fetch;
let calls = [];

/** Answers every fetch with the next canned response and records the request. */
function stub(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) });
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

/** The events the API streams for a message with these blocks. A tool call's `json` is the text of its arguments. */
function reply({ id = 'msg_1', blocks = [], stop = 'tool_use', usage = {}, finish = true }) {
  const events = [
    { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: 'claude-x-served', content: [], stop_reason: null, usage: { input_tokens: 4, cache_creation_input_tokens: 600, cache_read_input_tokens: 0, output_tokens: 1, ...usage.start } } },
    { type: 'ping' },
  ];
  blocks.forEach((block, index) => {
    const delta = (fields) => events.push({ type: 'content_block_delta', index, delta: fields });
    if (block.type === 'thinking') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      delta({ type: 'thinking_delta', thinking: block.thinking });
      if (block.signature) delta({ type: 'signature_delta', signature: block.signature });
    } else if (block.type === 'text') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      delta({ type: 'text_delta', text: block.text.slice(0, 3) });
      delta({ type: 'text_delta', text: block.text.slice(3) });
    } else if (block.type === 'tool_use') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: 'bash', input: {}, caller: { type: 'direct' } } });
      delta({ type: 'input_json_delta', partial_json: '' });
      delta({ type: 'input_json_delta', partial_json: block.json.slice(0, 7) });
      delta({ type: 'input_json_delta', partial_json: block.json.slice(7) });
    } else {
      // Arrives whole, with no deltas.
      events.push({ type: 'content_block_start', index, content_block: block });
    }
    events.push({ type: 'content_block_stop', index });
  });
  if (finish) {
    events.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { input_tokens: null, output_tokens: 90, ...usage.end } });
    events.push({ type: 'message_stop' });
  }
  return { sse: sse(events) };
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const conversation = (overrides = {}) =>
  open({ url: URL_, headers: { 'x-api-key': 'k', 'anthropic-version': '2026-10-21' }, model: 'claude-x', effort: 'max', maxOutputTokens: 128000, text: 'Draw a square', tool, ...overrides });

const THINKING = { type: 'thinking', thinking: '', signature: 'sig-one' };
const REDACTED = { type: 'redacted_thinking', data: 'opaque' };
const call = (id, command) => ({ type: 'tool_use', id, json: JSON.stringify({ command }) });
const sentCall = (id, command) => ({ type: 'tool_use', id, name: 'bash', input: { command }, caller: { type: 'direct' } });

test('the first request is the plain run with the tool added and the request marked for the cache', async () => {
  stub(reply({ blocks: [call('toolu_1', 'ls')] }));
  await conversation().ask();
  assert.equal(calls[0].url, URL_);
  assert.equal(calls[0].headers['x-api-key'], 'k');
  assert.deepEqual(calls[0].body, {
    model: 'claude-x',
    max_tokens: 128000,
    output_config: { effort: 'max' },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Draw a square', cache_control: CACHE }] }],
    stream: true,
    tools: [{ name: 'bash', description: tool.description, input_schema: tool.parameters }],
  });
  // No system prompt, no tool_choice, no thinking setting: the model's own defaults.
  for (const field of ['system', 'tool_choice', 'thinking', 'temperature']) assert.equal(field in calls[0].body, false, field);
});

test("a preset's extra fields are merged into every request, and a missing effort or cap is left out", async () => {
  stub(reply({ blocks: [call('toolu_1', 'ls')] }));
  await conversation({ effort: undefined, maxOutputTokens: undefined, extraBody: { output_config: { effort: 'low' }, metadata: { user_id: 'u' } } }).ask();
  assert.deepEqual(calls[0].body.output_config, { effort: 'low' });
  assert.deepEqual(calls[0].body.metadata, { user_id: 'u' });
  assert.equal('max_tokens' in calls[0].body, false);
});

test('a reply with thinking and tool calls is read into calls, text and usage', async () => {
  stub(
    reply({
      blocks: [THINKING, REDACTED, { type: 'text', text: 'Looking first.' }, call('toolu_1', 'view drawing.svg'), call('toolu_2', 'check "drawing.svg"\n')],
      usage: { start: { input_tokens: 4, cache_creation_input_tokens: 263, cache_read_input_tokens: 607 }, end: { output_tokens: 164, output_tokens_details: { thinking_tokens: 120 } } },
    }),
  );
  const turn = await conversation().ask();
  assert.deepEqual(turn.calls, [
    { id: 'toolu_1', command: 'view drawing.svg' },
    { id: 'toolu_2', command: 'check "drawing.svg"\n' },
  ]);
  assert.equal(turn.text, 'Looking first.');
  assert.equal(turn.ended, 'calls');
  assert.equal(turn.id, 'msg_1');
  assert.equal(turn.servedModel, 'claude-x-served');
  // Input is everything sent: what the cache held, what it took, and the rest.
  assert.deepEqual(turn.usage, { input: 874, output: 164, cached: 607, reasoning: 120 });
  assert.equal('cost' in turn.usage, false);
  // The record is the message as a request without `stream` would have returned it.
  assert.equal(turn.raw.id, 'msg_1');
  assert.equal(turn.raw.model, 'claude-x-served');
  assert.equal(turn.raw.stop_reason, 'tool_use');
  assert.equal(turn.raw.usage.cache_read_input_tokens, 607);
  assert.equal(turn.raw.usage.input_tokens, 4);
  assert.deepEqual(turn.raw.content, [THINKING, REDACTED, { type: 'text', text: 'Looking first.' }, sentCall('toolu_1', 'view drawing.svg'), sentCall('toolu_2', 'check "drawing.svg"\n')]);
});

test('the next request echoes the reply unchanged and answers each call with its text and images', async () => {
  stub(reply({ blocks: [THINKING, REDACTED, { type: 'text', text: 'Looking first.' }, call('toolu_1', 'view drawing.svg'), call('toolu_2', 'check drawing.svg')] }), reply({ id: 'msg_2', blocks: [call('toolu_3', 'submit')] }), reply({ id: 'msg_3', blocks: [call('toolu_4', 'true')] }));
  const talk = conversation();
  await talk.ask();
  talk.answer([
    { id: 'toolu_1', text: 'exit code 0\n[reply 1 of 30, minute 0 of 60]', images: [{ mime: 'image/png', data: 'UE5H' }, { mime: 'image/jpeg', data: 'SlBH' }] },
    { id: 'toolu_2', text: 'exit code 0\nok\n[reply 1 of 30, minute 0 of 60]', images: [] },
  ]);
  const second = await talk.ask();
  assert.equal(second.id, 'msg_2');

  const results = [
    {
      type: 'tool_result',
      tool_use_id: 'toolu_1',
      content: [
        { type: 'text', text: 'exit code 0\n[reply 1 of 30, minute 0 of 60]' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SlBH' } },
      ],
    },
    { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'exit code 0\nok\n[reply 1 of 30, minute 0 of 60]' }] },
  ];
  assert.deepEqual(calls[1].body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'Draw a square' }] },
    { role: 'assistant', content: [THINKING, REDACTED, { type: 'text', text: 'Looking first.' }, sentCall('toolu_1', 'view drawing.svg'), sentCall('toolu_2', 'check drawing.svg')] },
    { role: 'user', content: [results[0], { ...results[1], cache_control: CACHE }] },
  ]);
  // Everything but the turns is the same in every request, or the cache misses.
  assert.deepEqual({ ...calls[1].body, messages: null }, { ...calls[0].body, messages: null });

  // One cache mark per request, always on the last block, and the earlier turns unchanged beneath it.
  talk.answer([{ id: 'toolu_3', text: 'exit code 0', images: [] }]);
  await talk.ask();
  const sent = calls[2].body.messages;
  assert.equal(JSON.stringify(sent).split('cache_control').length - 1, 1);
  assert.deepEqual(sent.at(-1).content.at(-1).cache_control, CACHE);
  assert.deepEqual(sent.slice(0, 2), calls[1].body.messages.slice(0, 2));
  assert.deepEqual(sent[2], { role: 'user', content: results });
  assert.deepEqual(sent[3], { role: 'assistant', content: [sentCall('toolu_3', 'submit')] });
});

test('a call whose arguments cannot be read is an error the loop answers, and still gets its result', async () => {
  stub(
    reply({
      blocks: [
        { type: 'tool_use', id: 'toolu_1', json: '{"command": "echo hi' },
        { type: 'tool_use', id: 'toolu_2', json: '{"cmd": "ls"}' },
        { type: 'tool_use', id: 'toolu_3', json: '["ls"]' },
        call('toolu_4', 'ls'),
      ],
    }),
    reply({ id: 'msg_2', blocks: [call('toolu_5', 'ls')] }),
  );
  const talk = conversation();
  const turn = await talk.ask();
  assert.equal(turn.ended, 'calls');
  assert.deepEqual(turn.calls.map((c) => [c.id, typeof c.command, typeof c.error]), [
    ['toolu_1', 'undefined', 'string'],
    ['toolu_2', 'undefined', 'string'],
    ['toolu_3', 'undefined', 'string'],
    ['toolu_4', 'string', 'undefined'],
  ]);
  assert.match(turn.calls[0].error, /not valid JSON/);
  assert.match(turn.calls[1].error, /no "command"/);
  // What arrived is kept for the record.
  assert.equal(turn.raw.content[0].partial_json, '{"command": "echo hi');

  talk.answer(turn.calls.map((c) => ({ id: c.id, text: c.error ?? 'exit code 0', images: [] })));
  await talk.ask();
  const [, assistant, user] = calls[1].body.messages;
  // The API takes an object for a call's arguments, so an unreadable one goes back empty.
  assert.deepEqual(assistant.content.map((block) => block.input), [{}, { cmd: 'ls' }, {}, { command: 'ls' }]);
  assert.deepEqual(user.content.map((block) => [block.tool_use_id, block.is_error ?? false]), [
    ['toolu_1', true],
    ['toolu_2', true],
    ['toolu_3', true],
    ['toolu_4', false],
  ]);
});

test('a reply that calls no tool is kept as it came, and what the harness says next follows it', async () => {
  stub(reply({ blocks: [THINKING, { type: 'text', text: 'All done!' }], stop: 'end_turn' }), reply({ id: 'msg_2', blocks: [call('toolu_1', 'submit')] }));
  const talk = conversation();
  const turn = await talk.ask();
  assert.equal(turn.ended, 'complete');
  assert.deepEqual(turn.calls, []);
  assert.equal(turn.text, 'All done!');
  talk.say('Call the tool.');
  await talk.ask();
  assert.deepEqual(calls[1].body.messages.slice(1), [
    { role: 'assistant', content: [THINKING, { type: 'text', text: 'All done!' }] },
    { role: 'user', content: [{ type: 'text', text: 'Call the tool.', cache_control: CACHE }] },
  ]);
});

test('a reply cut off inside a tool call has no calls, and only what came before the call stays', async () => {
  stub(
    reply({ blocks: [THINKING, { type: 'text', text: 'Writing the file.' }, { type: 'thinking', thinking: '', signature: 'sig-two' }, { type: 'tool_use', id: 'toolu_1', json: '{"command": "cat > drawing.svg <<EOF\\n<svg' }], stop: 'max_tokens' }),
    reply({ id: 'msg_2', blocks: [call('toolu_2', 'ls')] }),
  );
  const talk = conversation();
  const turn = await talk.ask();
  assert.equal(turn.ended, 'truncated');
  assert.deepEqual(turn.calls, []);
  assert.equal(turn.text, 'Writing the file.');
  assert.equal(turn.raw.content.length, 4);
  talk.say('That reply was cut off.');
  await talk.ask();
  // The half-written call is gone, and so is the thinking left at the end with nothing after it.
  assert.deepEqual(calls[1].body.messages.slice(1), [
    { role: 'assistant', content: [THINKING, { type: 'text', text: 'Writing the file.' }] },
    { role: 'user', content: [{ type: 'text', text: 'That reply was cut off.', cache_control: CACHE }] },
  ]);
});

test('a cut-off reply drops its finished calls too, and one with nothing else to keep leaves no turn', async () => {
  stub(reply({ blocks: [THINKING, call('toolu_1', 'ls'), { type: 'tool_use', id: 'toolu_2', json: '{"comm' }], stop: 'max_tokens' }), reply({ id: 'msg_2', blocks: [{ type: 'thinking', thinking: '', signature: '' }], stop: 'max_tokens' }), reply({ id: 'msg_3', blocks: [call('toolu_3', 'ls')] }));
  const talk = conversation();
  assert.deepEqual((await talk.ask()).calls, []);
  talk.say('Cut off.');
  assert.equal((await talk.ask()).ended, 'truncated');
  talk.say('Cut off again.');
  await talk.ask();
  // No call is left without a result, and no turn is left empty.
  assert.deepEqual(calls[2].body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'Draw a square' }] },
    { role: 'user', content: [{ type: 'text', text: 'Cut off.' }] },
    { role: 'user', content: [{ type: 'text', text: 'Cut off again.', cache_control: CACHE }] },
  ]);
});

test('a refusal is told apart, with why in the record', async () => {
  const refusal = reply({ blocks: [{ type: 'text', text: 'I can' }], stop: 'refusal' });
  stub({
    sse: sse([
      { type: 'message_start', message: { id: 'msg_r', model: 'claude-x-served', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: null } }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ]),
  });
  const turn = await conversation().ask();
  assert.equal(turn.ended, 'refused');
  assert.deepEqual(turn.calls, []);
  assert.deepEqual(turn.usage, { input: 10, output: 3, cached: 0, reasoning: 0 });
  assert.equal(turn.raw.stop_details.category, 'cyber');

  stub(refusal);
  assert.equal((await conversation().ask()).ended, 'refused');
});

test('a failed or broken-off request throws, changes nothing, and can be asked again', async () => {
  const good = reply({ blocks: [call('toolu_1', 'ls')] });
  // An error in the stream, a stream that ends before the reply does, and an error status.
  const broken = [
    { sse: sse([{ type: 'message_start', message: { id: 'm', usage: {} } }, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]) },
    reply({ blocks: [{ type: 'text', text: 'Half a rep' }], finish: false }),
    { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } } },
  ];
  for (const failure of broken) {
    stub(failure, good, good);
    const talk = conversation();
    await assert.rejects(talk.ask(), ProviderError);
    const turn = await talk.ask();
    assert.equal(turn.calls[0].command, 'ls');
    assert.deepEqual(calls[1].body, calls[0].body);
    // And after a reply, a failure leaves the conversation where the reply left it.
    talk.answer([{ id: 'toolu_1', text: 'exit code 0', images: [] }]);
    stub(failure, good);
    await assert.rejects(talk.ask(), ProviderError);
    await talk.ask();
    assert.deepEqual(calls[1].body, calls[0].body);
    assert.equal(calls[1].body.messages.length, 3);
  }
});

test('close does nothing and never throws', async () => {
  assert.equal(await conversation().close(), undefined);
});
