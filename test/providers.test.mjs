import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ProviderError, providers, timing } from '../scripts/providers.mjs';

timing.pollMs = 0;

const SVG = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const realFetch = globalThis.fetch;
let calls = [];

/** Answers every fetch with the next canned response and records the request. */
function stub(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const { status = 200, body } = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(body), { status, headers: { 'retry-after': '0' } });
  };
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const ask = (name, model = 'm', effort) => {
  process.env[providers[name].key] = 'test-key';
  return providers[name].generate({ model, text: 'Draw a square', maxOutputTokens: 1000, effort });
};

test('OpenAI: runs in the background at the given effort, reads message text, skips reasoning', async () => {
  stub({ body: { id: 'resp_1', status: 'queued' } }, { body: { id: 'resp_1', status: 'in_progress' } }, {
    body: {
      id: 'resp_1',
      model: 'gpt-x-2026',
      status: 'completed',
      output: [
        { type: 'reasoning', summary: [] },
        { type: 'message', content: [{ type: 'output_text', text: SVG.slice(0, 20) }, { type: 'output_text', text: SVG.slice(20) }] },
      ],
      usage: { input_tokens: 12, output_tokens: 340 },
    },
  });
  const answer = await ask('openai', 'gpt-x', 'max');
  assert.deepEqual(answer, { text: SVG, ended: 'complete', id: 'resp_1', servedModel: 'gpt-x-2026', usage: { input: 12, output: 340 } });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(calls[0].headers.Authorization, 'Bearer test-key');
  assert.deepEqual(calls[0].body, { model: 'gpt-x', input: 'Draw a square', max_output_tokens: 1000, reasoning: { effort: 'max' }, background: true, store: true });
  // Polled until done, then the stored copy is deleted.
  assert.deepEqual(calls.slice(1).map((c) => `${c.method} ${c.url}`), [
    'GET https://api.openai.com/v1/responses/resp_1',
    'GET https://api.openai.com/v1/responses/resp_1',
    'DELETE https://api.openai.com/v1/responses/resp_1',
  ]);
});

test('OpenAI: a cut-off answer and a refusal are told apart', async () => {
  stub({ body: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] } });
  assert.equal((await ask('openai')).ended, 'truncated');
  stub({ body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }] } });
  assert.equal((await ask('openai')).ended, 'refused');
  stub({ body: { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] } });
  assert.equal((await ask('openai')).ended, 'refused');
});

test('xAI: same shape, input sent as a message list', async () => {
  stub({ body: { id: 'x1', model: 'grok', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: SVG }] }] } });
  assert.equal((await ask('xai', 'grok')).text, SVG);
  assert.equal(calls[0].url, 'https://api.x.ai/v1/responses');
  assert.deepEqual(calls[0].body.input, [{ role: 'user', content: 'Draw a square' }]);
});

test('Gemini: reads model output steps, skips thoughts', async () => {
  stub({
    body: {
      id: 'int_1',
      model: 'gemini-x',
      status: 'completed',
      steps: [
        { type: 'thought', content: [{ type: 'text', text: 'thinking about squares' }] },
        { type: 'model_output', content: [{ type: 'text', text: SVG }] },
      ],
      usage: { total_input_tokens: 9, total_output_tokens: 200 },
    },
  });
  const answer = await ask('gemini', 'gemini-x', 'high');
  assert.deepEqual(answer, { text: SVG, ended: 'complete', id: 'int_1', servedModel: 'gemini-x', usage: { input: 9, output: 200 } });
  assert.equal(calls[0].headers['x-goog-api-key'], 'test-key');
  assert.deepEqual(calls[0].body, { model: 'gemini-x', input: 'Draw a square', background: true, generation_config: { max_output_tokens: 1000, thinking_level: 'high' } });
  assert.deepEqual(calls.slice(1).map((c) => c.method), ['DELETE']);
});

test('Gemini: a safety block is an answer, not a failed request', async () => {
  stub({ status: 400, body: { error: { code: 'safety', message: 'blocked' } } });
  assert.equal((await ask('gemini')).ended, 'refused');
  assert.equal(calls.length, 1);
  stub({ status: 400, body: { error: { code: 'invalid_argument', message: 'bad model' } } });
  await assert.rejects(ask('gemini'), ProviderError);
});

test('OpenRouter: reads the choice, and treats an error inside a 200 as a failure', async () => {
  stub({ body: { id: 'gen-1', model: 'lab/model', choices: [{ finish_reason: 'stop', message: { content: SVG } }], usage: { prompt_tokens: 5, completion_tokens: 90 } } });
  const answer = await ask('openrouter', 'lab/model');
  assert.deepEqual(answer, { text: SVG, ended: 'complete', id: 'gen-1', servedModel: 'lab/model', usage: { input: 5, output: 90 } });
  assert.equal(calls[0].body.max_tokens, 1000);

  stub({ body: { choices: [{ finish_reason: 'length', message: { content: '' } }] } });
  assert.equal((await ask('openrouter')).ended, 'truncated');
  stub({ body: { error: { code: 502, message: 'upstream died' } } });
  await assert.rejects(ask('openrouter'), ProviderError);
});

test('rate limits are waited out; a bad key is not retried', async () => {
  stub(
    { status: 429, body: { error: { code: 'rate_limit_exceeded' } } },
    { body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: SVG }] }] } },
  );
  assert.equal((await ask('openai')).text, SVG);
  assert.equal(calls.length, 2);

  stub({ status: 401, body: { error: { message: 'bad key' } } });
  await assert.rejects(ask('openai'), /401/);
  assert.equal(calls.length, 1);

  stub({ status: 429, body: { error: { code: 'credit_balance_exhausted' } } });
  await assert.rejects(ask('openai'), ProviderError);
  assert.equal(calls.length, 1);
});
