import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { open } from '../harness/adapters/interactions.mjs';
import { tool } from '../harness/request.mjs';
import { ProviderError, timing } from '../src/model-apis.js';

const URL_ = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const at = (id) => `${URL_}/${id}`;
const realFetch = globalThis.fetch;
const realPoll = timing.pollMs;
timing.pollMs = 0;
let calls = [];

/** Answers every fetch with the next canned response (the last one repeats) and records the request. */
function stub(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const { status = 200, body = {} } = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
}

const conversation = (options = {}) =>
  open({ url: URL_, headers: { 'x-goog-api-key': 'k' }, model: 'gemini-x', effort: 'high', maxOutputTokens: 65536, text: 'Draw a square', tool, ...options });

const started = (id) => ({ body: { id, status: 'in_progress', object: 'interaction', model: 'gemini-x' } });
const THOUGHT = { type: 'thought', signature: 'sig-1' };
const fnCall = (id, args) => ({ type: 'function_call', id, name: 'bash', arguments: args });
const USAGE = { total_input_tokens: 1200, total_cached_tokens: 800, total_output_tokens: 40, total_thought_tokens: 300, total_tokens: 1540 };

/** An ended interaction as GET returns it: the steps we sent, then the model's. */
function ended(id, { status = 'requires_action', sent = [{ type: 'user_input', content: [{ type: 'text', text: 'Draw a square' }] }], steps = [], usage = USAGE, ...rest } = {}) {
  return { body: { id, status, model: 'gemini-x-served', object: 'interaction', steps: [...sent, ...steps], usage, ...rest } };
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

test.after(() => {
  timing.pollMs = realPoll;
});

test('the first request is the plain run in the background with the tool added, and no system instruction', async () => {
  stub(started('i1'), ended('i1', { steps: [fnCall('c1', { command: 'ls' })] }));
  await conversation({ extraBody: { service_tier: 'flex' } }).ask();
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, URL_);
  assert.equal(calls[0].headers['x-goog-api-key'], 'k');
  assert.deepEqual(calls[0].body, {
    model: 'gemini-x',
    input: 'Draw a square',
    background: true,
    generation_config: { max_output_tokens: 65536, thinking_level: 'high' },
    tools: [{ type: 'function', name: 'bash', description: tool.description, parameters: tool.parameters }],
    service_tier: 'flex',
  });
});

test('a reply is polled until it ends, and its thought and calls are read into calls, text and usage', async () => {
  stub(
    started('i1'),
    { body: { id: 'i1', status: 'in_progress' } },
    ended('i1', {
      steps: [THOUGHT, { type: 'model_output', content: [{ type: 'text', text: 'Starting.' }] }, fnCall('c1', { command: 'ls -la' }), fnCall('c2', { cmd: 'pwd' }), { ...fnCall('c3', { command: 'x' }), name: 'python' }],
    }),
  );
  const turn = await conversation().ask();
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['POST ' + URL_, 'GET ' + at('i1'), 'GET ' + at('i1')],
  );
  assert.equal(turn.ended, 'calls');
  assert.equal(turn.text, 'Starting.');
  assert.equal(turn.id, 'i1');
  assert.equal(turn.servedModel, 'gemini-x-served');
  assert.deepEqual(turn.calls[0], { id: 'c1', command: 'ls -la' });
  assert.equal(turn.calls[1].id, 'c2');
  assert.match(turn.calls[1].error, /no "command" string/);
  assert.match(turn.calls[2].error, /no tool named "python"/);
  // Thoughts are counted apart from output by Google and billed as output.
  assert.deepEqual(turn.usage, { input: 1200, output: 340, cached: 800, reasoning: 300 });
  assert.equal(turn.raw.steps.length, 6);
});

test('the next request chains to the reply and answers each call in order, pictures inside the result', async () => {
  stub(
    started('i1'),
    ended('i1', { steps: [THOUGHT, fnCall('c1', { command: 'view drawing.svg' }), fnCall('c2', {})] }),
    started('i2'),
    ended('i2', { status: 'completed', sent: [], steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Done.' }] }] }),
  );
  const talk = conversation();
  const first = await talk.ask();
  talk.answer([
    { id: 'c1', text: 'exit code 0\n[reply 1 of 30]', images: [{ mime: 'image/png', data: 'iVBOR' }] },
    { id: first.calls[1].id, text: first.calls[1].error, images: [] },
  ]);
  const turn = await talk.ask();
  assert.equal(turn.ended, 'complete');
  assert.equal(turn.text, 'Done.');
  const body = calls[2].body;
  assert.equal(body.previous_interaction_id, 'i1');
  assert.deepEqual(body.generation_config, { max_output_tokens: 65536, thinking_level: 'high' });
  assert.equal(body.background, true);
  assert.equal(body.tools.length, 1);
  assert.deepEqual(body.input, [
    {
      type: 'function_result',
      name: 'bash',
      call_id: 'c1',
      result: [
        { type: 'text', text: 'exit code 0\n[reply 1 of 30]' },
        { type: 'image', mime_type: 'image/png', data: 'iVBOR' },
      ],
    },
    { type: 'function_result', name: 'bash', call_id: 'c2', result: [{ type: 'text', text: first.calls[1].error }] },
  ]);

  // A plain message after a reply with no call chains the same way.
  stub(started('i3'), ended('i3', { status: 'completed', sent: [] }));
  talk.say('Run a command.');
  await talk.ask();
  assert.equal(calls[0].body.previous_interaction_id, 'i2');
  assert.deepEqual(calls[0].body.input, [{ type: 'user_input', content: [{ type: 'text', text: 'Run a command.' }] }]);
});

test('a cut-off reply runs none of its calls, and the next request replays it after the last reply that can be chained to', async () => {
  const cutSteps = [THOUGHT, { type: 'model_output', content: [{ type: 'text', text: 'Writing' }] }, fnCall('c2', { command: 'ls' })];
  stub(
    started('i1'),
    ended('i1', { steps: [fnCall('c1', { command: 'ls' })] }),
    started('i2'),
    ended('i2', { status: 'incomplete', sent: [], steps: cutSteps, continuation_token: 'tok' }),
    started('i3'),
    ended('i3', { status: 'incomplete', sent: [], steps: [] }),
    started('i4'),
    ended('i4', { sent: [], steps: [fnCall('c3', { command: 'ls' })] }),
  );
  const talk = conversation();
  await talk.ask();
  talk.answer([{ id: 'c1', text: 'ok', images: [] }]);
  const cut = await talk.ask();
  assert.equal(cut.ended, 'truncated');
  assert.deepEqual(cut.calls, []);
  assert.equal(cut.text, 'Writing');
  talk.say('Cut off.');
  assert.equal((await talk.ask()).ended, 'truncated');
  talk.say('Cut off again.');
  const turn = await talk.ask();
  assert.equal(turn.calls[0].command, 'ls');

  const result = { type: 'function_result', name: 'bash', call_id: 'c1', result: [{ type: 'text', text: 'ok' }] };
  const notRun = { type: 'function_result', name: 'bash', call_id: 'c2', result: [{ type: 'text', text: 'Not run: the reply ended before this call could be made.' }] };
  const said = (text) => ({ type: 'user_input', content: [{ type: 'text', text }] });
  // Every request after the cut chains to i1, the last reply that ended whole.
  assert.deepEqual(
    [calls[4].body, calls[6].body].map((body) => body.previous_interaction_id),
    ['i1', 'i1'],
  );
  assert.deepEqual(calls[4].body.input, [result, ...cutSteps, notRun, said('Cut off.')]);
  assert.deepEqual(calls[6].body.input, [result, ...cutSteps, notRun, said('Cut off.'), said('Cut off again.')]);

  // Once a reply ends whole, the next request chains to it and resends nothing.
  stub(started('i5'), ended('i5', { status: 'completed', sent: [] }));
  talk.answer([{ id: 'c3', text: 'ok', images: [] }]);
  await talk.ask();
  assert.equal(calls[0].body.previous_interaction_id, 'i4');
  assert.equal(calls[0].body.input.length, 1);
});

test('a first reply cut off is replayed without a chain', async () => {
  stub(started('i1'), ended('i1', { status: 'incomplete', steps: [THOUGHT] }), started('i2'), ended('i2', { sent: [], steps: [fnCall('c1', { command: 'ls' })] }));
  const talk = conversation();
  assert.equal((await talk.ask()).ended, 'truncated');
  talk.say('Cut off.');
  await talk.ask();
  assert.equal(calls[2].body.previous_interaction_id, undefined);
  assert.deepEqual(calls[2].body.input, [
    { type: 'user_input', content: [{ type: 'text', text: 'Draw a square' }] },
    THOUGHT,
    { type: 'user_input', content: [{ type: 'text', text: 'Cut off.' }] },
  ]);
});

test('a safety block is a refusal, whether the request is refused or the interaction fails on it', async () => {
  stub({ status: 400, body: { error: { code: 'safety', message: 'blocked' } } });
  let turn = await conversation().ask();
  assert.equal(turn.ended, 'refused');
  assert.deepEqual(turn.calls, []);
  assert.equal(turn.raw.code, 'safety');

  stub(started('i1'), { body: { id: 'i1', status: 'failed', model: 'gemini-x', error: { code: 'prohibited_content', message: 'no' }, usage: { total_input_tokens: 9 } } });
  turn = await conversation().ask();
  assert.equal(turn.ended, 'refused');
  assert.equal(turn.id, 'i1');
  assert.equal(turn.usage.input, 9);
  assert.equal(turn.raw.error.code, 'prohibited_content');
});

test('a failed request or interaction throws, changes nothing, and can be asked again', async () => {
  const good = [started('i9'), ended('i9', { steps: [fnCall('c1', { command: 'ls' })] })];
  const failures = [
    [{ status: 400, body: { error: { code: 'invalid_request', message: 'bad' } } }],
    [started('i1'), { body: { id: 'i1', status: 'failed', error: { code: 'malformed_function_call' } } }],
    [started('i1'), { body: { id: 'i1', status: 'cancelled' } }],
  ];
  for (const failure of failures) {
    stub(...failure, ...good);
    const talk = conversation();
    await assert.rejects(talk.ask(), ProviderError);
    const turn = await talk.ask();
    assert.equal(turn.calls[0].command, 'ls');
    const posts = calls.filter((call) => call.method === 'POST');
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1].body, posts[0].body);
  }
});

test('a lost poll is looked at again before the reply is asked for afresh', async () => {
  const lost = { status: 404, body: { error: { code: 'not_found', message: 'gone' } } };
  stub(started('i1'), lost, lost, { body: {} }, started('i2'), ended('i2', { steps: [fnCall('c1', { command: 'ls' })] }));
  const talk = conversation();
  await assert.rejects(talk.ask(), ProviderError);
  await assert.rejects(talk.ask(), ProviderError);
  const turn = await talk.ask();
  assert.equal(turn.id, 'i2');
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['POST ' + URL_, 'GET ' + at('i1'), 'GET ' + at('i1'), 'POST ' + at('i1') + '/cancel', 'POST ' + URL_, 'GET ' + at('i2')],
  );
  assert.deepEqual(calls[4].body, calls[0].body);
});

test('close deletes every interaction it made, cancels one still running, and never throws', async () => {
  stub(started('i1'), ended('i1', { steps: [fnCall('c1', { command: 'ls' })] }), started('i2'), { status: 404, body: {} });
  const talk = conversation();
  await talk.ask();
  talk.answer([{ id: 'c1', text: 'ok', images: [] }]);
  await assert.rejects(talk.ask(), ProviderError);
  stub({ status: 404, body: { error: { code: 'not_found' } } });
  await talk.close();
  assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`).sort(), ['DELETE ' + at('i1'), 'DELETE ' + at('i2'), 'POST ' + at('i2') + '/cancel'].sort());

  // With no network at all (one retry, so this takes a couple of seconds).
  stub(started('i1'), ended('i1', { steps: [fnCall('c1', { command: 'ls' })] }));
  const offline = conversation();
  await offline.ask();
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await offline.close();
});
