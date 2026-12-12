import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerRpc, environment, flags, session, toolName } from '../harness/claude-code.mjs';
import { cutOff, noCommand, tool } from '../harness/request.mjs';
import { ProviderError } from '../src/model-apis.js';

const limits = { replies: 3, minutes: 60, commandSeconds: 120, outputChars: 10_000, misses: 2 };
const PNG = { mime: 'image/png', data: 'iVBORw0KGgo=' };

/** A sandbox that records the commands it was given and answers each from `answers`. */
function fakeSandbox(answers = {}) {
  const ran = [];
  return {
    ran,
    async run(command) {
      ran.push(command);
      return { code: 0, output: `ran ${command}\n`, timedOut: false, images: [], submitted: false, ...answers[command] };
    },
  };
}

/** Claude Code's stream-json events for one reply. `calls` are [id, command] pairs. */
function reply({ id = 'msg_1', text = '', calls = [], stop = calls.length ? 'tool_use' : 'end_turn', usage = {} }) {
  const wrap = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null });
  const events = [wrap({ type: 'message_start', message: { id, model: 'claude-x', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 1 } } })];
  let index = 0;
  if (text) {
    events.push(wrap({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }));
    events.push(wrap({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }));
    events.push(wrap({ type: 'content_block_stop', index }));
    index += 1;
  }
  for (const [callId, command] of calls) {
    events.push(wrap({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: callId, name: toolName(tool), input: {} } }));
    const json = JSON.stringify({ command });
    events.push(wrap({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(0, 5) } }));
    events.push(wrap({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(5) } }));
    events.push(wrap({ type: 'content_block_stop', index }));
    index += 1;
  }
  events.push(wrap({ type: 'message_delta', delta: { stop_reason: stop }, usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 40, output_tokens_details: { thinking_tokens: 10 }, ...usage } }));
  events.push(wrap({ type: 'message_stop' }));
  return events;
}

const init = (tools = [toolName(tool)], extra = {}) => ({ type: 'system', subtype: 'init', tools, mcp_servers: [{ name: 'vb', status: 'connected' }], apiKeySource: 'none', model: 'claude-x', ...extra });
const result = (extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', ...extra });

function start(sandbox = fakeSandbox(), budget = limits) {
  const said = [];
  let ended = 0;
  const run = session({ tool, sandbox, limits: budget, say: (text) => said.push(text), end: () => (ended += 1) });
  return { run, said, sandbox, ended: () => ended };
}

test('a reply with two calls: each runs once, in order, with the reply number in its result', async () => {
  const { run, sandbox, ended } = start();
  run.handle(init());
  for (const event of reply({ text: 'Let me look.', calls: [['toolu_a', 'echo one'], ['toolu_b', 'view drawing.svg']] })) run.handle(event);
  const first = await run.call({ id: 'toolu_a', input: { command: 'echo one' } });
  assert.match(first.text, /^exit code 0\nran echo one\n\[reply 1 of 3, minute 0 of 60\]$/);
  assert.equal(ended(), 0);

  const second = await run.call({ id: 'toolu_b', input: { command: 'view drawing.svg' } });
  assert.deepEqual(sandbox.ran, ['echo one', 'view drawing.svg']);
  assert.equal(second.images.length, 0);

  const out = run.outcome();
  assert.equal(out.replies, 1);
  assert.equal(out.exit, null);
  assert.deepEqual(out.responseIds, ['msg_1']);
  assert.equal(out.servedModel, 'claude-x');
  assert.deepEqual(out.usage, { input: 152, output: 40, cached: 50, reasoning: 10, cost: null });
  assert.equal(out.transcript[0].role, 'model');
  assert.equal(out.transcript[0].ended, 'calls');
  assert.equal(out.transcript[0].text, 'Let me look.');
  assert.deepEqual(out.transcript[0].calls, [{ id: 'toolu_a', command: 'echo one' }, { id: 'toolu_b', command: 'view drawing.svg' }]);
  assert.deepEqual(out.transcript[1].results.map((r) => r.id), ['toolu_a', 'toolu_b']);
  assert.equal(out.raw[0].type, 'session');
  assert.deepEqual(out.raw[0].init.tools, [toolName(tool)]);
});

test('a call that arrives before its reply has finished streaming waits for it', async () => {
  const { run, sandbox } = start();
  run.handle(init());
  const events = reply({ calls: [['toolu_a', 'echo one']] });
  const pending = run.call({ id: 'toolu_a', input: { command: 'echo one' } });
  await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual(sandbox.ran, []);
  for (const event of events) run.handle(event);
  assert.match((await pending).text, /reply 1 of 3/);
  assert.deepEqual(sandbox.ran, ['echo one']);
});

test('the images view made go back with the result, and count as looks', async () => {
  const { run } = start(fakeSandbox({ 'view x.png': { images: [PNG] } }));
  run.handle(init());
  for (const event of reply({ calls: [['toolu_a', 'view x.png']] })) run.handle(event);
  const answer = await answerRpc(
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'bash', arguments: { command: 'view x.png' }, _meta: { 'claudecode/toolUseId': 'toolu_a' } } },
    { tool, call: run.call },
  );
  assert.equal(answer.id, 7);
  assert.equal(answer.result.content[0].type, 'text');
  assert.deepEqual(answer.result.content[1], { type: 'image', data: PNG.data, mimeType: 'image/png' });
  assert.equal(run.outcome().looks, 1);
  assert.deepEqual(run.outcome().transcript[1].results[0].images, [PNG]);
});

test('after submit, the reply\'s other calls are not run and the run ends', async () => {
  const { run, sandbox, ended } = start(fakeSandbox({ submit: { submitted: true } }));
  run.handle(init());
  for (const event of reply({ calls: [['toolu_a', 'submit'], ['toolu_b', 'echo late']] })) run.handle(event);
  await run.call({ id: 'toolu_a', input: { command: 'submit' } });
  assert.equal(ended(), 0);
  const late = await run.call({ id: 'toolu_b', input: { command: 'echo late' } });
  assert.equal(late.text, 'Not run: the drawing was already submitted.');
  assert.deepEqual(sandbox.ran, ['submit']);
  assert.equal(run.exit, 'submitted');
  assert.equal(ended(), 1);
});

test('the last reply\'s calls run, then the run ends before another reply is asked for', async () => {
  const { run, sandbox, ended } = start(fakeSandbox(), { ...limits, replies: 2 });
  run.handle(init());
  for (const event of reply({ id: 'msg_1', calls: [['toolu_a', 'echo 1']] })) run.handle(event);
  await run.call({ id: 'toolu_a', input: { command: 'echo 1' } });
  assert.equal(ended(), 0);
  for (const event of reply({ id: 'msg_2', calls: [['toolu_b', 'echo 2']] })) run.handle(event);
  const last = await run.call({ id: 'toolu_b', input: { command: 'echo 2' } });
  assert.match(last.text, /\[reply 2 of 2, /);
  assert.equal(run.exit, 'replies');
  assert.equal(ended(), 1);
  // A reply Claude Code asked for anyway is neither counted nor run.
  for (const event of reply({ id: 'msg_3', calls: [['toolu_c', 'echo 3']] })) run.handle(event);
  const after = await run.call({ id: 'toolu_c', input: { command: 'echo 3' } });
  assert.match(after.text, /^Not run/);
  assert.deepEqual(sandbox.ran, ['echo 1', 'echo 2']);
  assert.equal(run.outcome().replies, 2);
});

test('a reply that ran no command is told so, and enough of them in a row end the run', () => {
  const { run, said, ended } = start();
  run.handle(init());
  for (const event of reply({ id: 'msg_1', text: 'Here is my plan.' })) run.handle(event);
  run.handle(result());
  assert.deepEqual(said, [noCommand]);
  for (const event of reply({ id: 'msg_2', text: 'Still planning.' })) run.handle(event);
  assert.equal(run.exit, 'no-commands');
  assert.equal(ended(), 1);
  const out = run.outcome();
  assert.deepEqual(out.transcript.map((entry) => entry.role), ['model', 'harness', 'model']);
  assert.equal(out.transcript[1].text, noCommand);
});

test('a reply cut off at the output cap: its calls are not run and it counts as a miss', async () => {
  const { run, sandbox } = start();
  run.handle(init());
  for (const event of reply({ calls: [['toolu_a', 'echo half']], stop: 'max_tokens' })) run.handle(event);
  const answer = await run.call({ id: 'toolu_a', input: { command: 'echo half' } });
  assert.equal(answer.text, cutOff);
  assert.deepEqual(sandbox.ran, []);
  assert.equal(run.outcome().transcript[0].ended, 'truncated');
  assert.deepEqual(run.outcome().transcript[0].calls, []);
});

test('a refusal ends the run', () => {
  const { run, ended } = start();
  run.handle(init());
  for (const event of reply({ stop: 'refusal' })) run.handle(event);
  assert.equal(run.exit, 'refused');
  assert.equal(ended(), 1);
});

test('the session must have our tool and nothing else, on the subscription', () => {
  let s = start();
  s.run.handle(init([toolName(tool), 'Bash']));
  assert.ok(s.run.failure instanceof ProviderError);
  assert.equal(s.run.failure.fatal, true);

  s = start();
  s.run.handle(init([]));
  assert.match(s.run.failure.message, /didn't get our tool/);

  s = start();
  s.run.handle(init(undefined, { apiKeySource: 'ANTHROPIC_API_KEY' }));
  assert.match(s.run.failure.message, /API key/);
  assert.equal(s.ended(), 1);
});

test('an error result is a ProviderError, not an answer', () => {
  const { run } = start();
  run.handle(init());
  run.handle(result({ subtype: 'error_during_execution', is_error: true, result: 'Not logged in · Please run /login' }));
  assert.ok(run.failure instanceof ProviderError);
  assert.equal(run.failure.fatal, true);
});

test('the time budget is checked where the loop checks it: after a reply\'s results', async () => {
  let now = 0;
  const said = [];
  const run = session({ tool, sandbox: fakeSandbox(), limits, say: (text) => said.push(text), end: () => {}, clock: () => now });
  run.handle(init());
  for (const event of reply({ calls: [['toolu_a', 'echo 1']] })) run.handle(event);
  now = 61 * 60000;
  const answer = await run.call({ id: 'toolu_a', input: { command: 'echo 1' } });
  assert.match(answer.text, /minute 0 of 60/);
  assert.equal(run.exit, 'time');
});

test('the MCP handshake offers exactly our tool', async () => {
  const call = async () => ({ text: 'x', images: [] });
  const hello = await answerRpc({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, { tool, call });
  assert.equal(hello.result.protocolVersion, '2025-11-25');
  assert.deepEqual(hello.result.capabilities, { tools: {} });
  assert.equal(await answerRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, { tool, call }), null);
  const listed = await answerRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { tool, call });
  assert.deepEqual(listed.result.tools, [{ name: 'bash', description: tool.description, inputSchema: tool.parameters }]);
  const unknown = await answerRpc({ jsonrpc: '2.0', id: 2, method: 'server/discover' }, { tool, call });
  assert.equal(unknown.error.code, -32601);
});

test('Claude Code gets no API key, base URL or parent session settings, and no tools of its own', () => {
  const env = environment(
    { maxOutputTokens: 64000, limits },
    { PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'x', CLAUDE_CODE_OAUTH_TOKEN: 't', MCP_TIMEOUT: '1' },
  );
  assert.equal(env.PATH, '/bin');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 't');
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'MCP_TIMEOUT']) assert.equal(env[name], undefined);
  assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '64000');
  assert.equal(env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY, '1');

  const args = flags({ model: 'claude-x', effort: 'high', limits, tool, mcpUrl: 'http://127.0.0.1:1/mcp/abc' });
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after('--system-prompt'), '');
  assert.equal(after('--tools'), '');
  assert.equal(after('--setting-sources'), '');
  assert.equal(after('--allowedTools'), 'mcp__vb__bash');
  assert.equal(after('--effort'), 'high');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(after('--mcp-config')), { mcpServers: { vb: { type: 'http', url: 'http://127.0.0.1:1/mcp/abc' } } });
});

test('a request Claude Code makes again (api_retry) doesn\'t count against the time budget', async () => {
  let now = 0;
  const run = session({ tool, sandbox: fakeSandbox(), limits, say: () => {}, end: () => {}, clock: () => now });
  run.handle(init());
  now = 2 * 60000;
  run.handle({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 7, retry_delay_ms: 520, error_status: 529, error: 'overloaded' });
  now = 32 * 60000;
  for (const event of reply({ calls: [['toolu_a', 'echo 1']] })) run.handle(event);
  now = 33 * 60000;
  const answer = await run.call({ id: 'toolu_a', input: { command: 'echo 1' } });
  assert.match(answer.text, /minute 2 of 60\]$/);
  const out = run.outcome();
  assert.equal(out.seconds, 180);
  assert.deepEqual(out.pausedSeconds, { retry: 1800 });
});
