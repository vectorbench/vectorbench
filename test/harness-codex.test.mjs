import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEATURES_OFF, atLimit, catalogEntry, catalogChanges, configFor, requestLine, session, threadParams } from '../harness/codex.mjs';
import { noCommand, tool } from '../harness/request.mjs';
import { ProviderError } from '../src/model-apis.js';

const limits = { replies: 3, minutes: 60, commandSeconds: 120, outputChars: 10_000, misses: 2 };
const PNG = { mime: 'image/png', data: 'iVBORw0KGgo=' };
const USAGE = { totalTokens: 150, inputTokens: 120, cachedInputTokens: 100, cacheWriteInputTokens: 0, outputTokens: 30, reasoningOutputTokens: 10 };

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

const raw = (item) => ({ method: 'rawResponseItem/completed', params: { threadId: 'th', turnId: 'tu', item } });
const call = (id, command) => raw({ type: 'function_call', id: `fc_${id}`, name: 'bash', arguments: JSON.stringify({ command }), call_id: id });
const said = (text) => raw({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });
const done = (id = 'resp_1', usage = USAGE) => ({ method: 'rawResponse/completed', params: { threadId: 'th', turnId: 'tu', responseId: id, usage } });
const turnDone = (status = 'completed', error = null) => ({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu', status, error } } });

/** Codex's notifications for one reply: its text, its calls ([id, command] pairs) and its end. */
const reply = ({ id = 'resp_1', text = '', calls = [] } = {}) => [...(text ? [said(text)] : []), ...calls.map(([callId, command]) => call(callId, command)), done(id)];

function start(sandbox = fakeSandbox(), budget = limits, clock) {
  const told = [];
  let ended = 0;
  const run = session({ tool, sandbox, limits: budget, say: (text) => told.push(text), end: () => (ended += 1), text: 'Draw this.', ...(clock && { clock }) });
  return { run, told, sandbox, ended: () => ended };
}

test('a reply with two calls: each runs once, in the reply\'s order however Codex sends them, with the reply number', async () => {
  const { run, sandbox, ended } = start();
  for (const event of reply({ text: 'Let me look.', calls: [['call_a', 'echo one'], ['call_b', 'view drawing.svg']] })) run.handle(event);
  // Codex sends a reply's calls at once; the second may come first.
  const second = run.call({ id: 'call_b' });
  const first = run.call({ id: 'call_a' });
  assert.match((await first).text, /^exit code 0\nran echo one\n\[reply 1 of 3, minute 0 of 60\]$/);
  await second;
  assert.deepEqual(sandbox.ran, ['echo one', 'view drawing.svg']);
  assert.equal(ended(), 0);

  const out = run.outcome();
  assert.equal(out.replies, 1);
  assert.equal(out.exit, null);
  assert.deepEqual(out.responseIds, ['resp_1']);
  assert.deepEqual(out.usage, { input: 120, output: 30, cached: 100, reasoning: 10, cost: null });
  assert.equal(out.transcript[0].role, 'model');
  assert.equal(out.transcript[0].ended, 'calls');
  assert.equal(out.transcript[0].text, 'Let me look.');
  assert.deepEqual(out.transcript[0].calls, [{ id: 'call_a', command: 'echo one' }, { id: 'call_b', command: 'view drawing.svg' }]);
  assert.deepEqual(out.transcript[1].results.map((r) => r.id), ['call_a', 'call_b']);
  assert.equal(out.raw[0].type, 'reply');
});

test('a call is run only once its reply has ended', async () => {
  const { run, sandbox } = start();
  run.handle(call('call_a', 'echo one'));
  const pending = run.call({ id: 'call_a' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(sandbox.ran, []);
  run.handle(done());
  assert.match((await pending).text, /reply 1 of 3/);
  assert.deepEqual(sandbox.ran, ['echo one']);
});

test('the images view made go back with the result, count as looks, and are counted again as Codex sends them on', async () => {
  const { run } = start(fakeSandbox({ 'view x.png': { images: [PNG] } }));
  for (const event of reply({ calls: [['call_a', 'view x.png']] })) run.handle(event);
  const result = await run.call({ id: 'call_a' });
  assert.deepEqual(result.images, [PNG]);
  run.handle(raw({ type: 'function_call_output', call_id: 'call_a', output: [{ type: 'input_text', text: result.text }, { type: 'input_image', image_url: `data:image/png;base64,${PNG.data}` }] }));
  const out = run.outcome();
  assert.equal(out.looks, 1);
  assert.equal(out.sent.images, 1);
  assert.deepEqual(out.transcript[1].results[0].images, [PNG]);
});

test('after submit, the reply\'s other calls are not run and the run ends once they are answered', async () => {
  const { run, sandbox, ended } = start(fakeSandbox({ submit: { submitted: true } }));
  for (const event of reply({ calls: [['call_a', 'submit'], ['call_b', 'echo late']] })) run.handle(event);
  await run.call({ id: 'call_a' });
  assert.equal(ended(), 0);
  const late = await run.call({ id: 'call_b' });
  assert.equal(late.text, 'Not run: the drawing was already submitted.');
  assert.deepEqual(sandbox.ran, ['submit']);
  assert.equal(run.exit, 'submitted');
  assert.equal(ended(), 1);
});

test('the last reply\'s calls run, then the run ends before Codex has the result, so no request follows', async () => {
  const { run, sandbox, ended } = start(fakeSandbox(), { ...limits, replies: 2 });
  for (const event of reply({ id: 'resp_1', calls: [['call_a', 'echo 1']] })) run.handle(event);
  await run.call({ id: 'call_a' });
  assert.equal(ended(), 0);
  for (const event of reply({ id: 'resp_2', calls: [['call_b', 'echo 2']] })) run.handle(event);
  let stoppedFirst = false;
  const last = run.call({ id: 'call_b' }).then((result) => {
    stoppedFirst = ended() === 1;
    return result;
  });
  assert.match((await last).text, /\[reply 2 of 2, /);
  assert.ok(stoppedFirst, 'Codex is stopped before the result is handed back');
  assert.equal(run.exit, 'replies');
  // A reply Codex streamed anyway is neither counted nor run.
  for (const event of reply({ id: 'resp_3', calls: [['call_c', 'echo 3']] })) run.handle(event);
  const after = await run.call({ id: 'call_c' });
  assert.match(after.text, /^Not run/);
  assert.deepEqual(sandbox.ran, ['echo 1', 'echo 2']);
  assert.equal(run.outcome().replies, 2);
});

test('the time budget is checked where the loop checks it, after a reply\'s results', async () => {
  let now = 0;
  const { run, ended } = start(fakeSandbox(), limits, () => now);
  for (const event of reply({ calls: [['call_a', 'echo 1']] })) run.handle(event);
  now = 61 * 60000;
  await run.call({ id: 'call_a' });
  assert.equal(run.exit, 'time');
  assert.equal(ended(), 1);
});

test('a reply that ran no command is told so in a new turn, and enough of them in a row end the run', () => {
  const { run, told, ended } = start();
  for (const event of reply({ id: 'resp_1', text: 'Here is my plan.' })) run.handle(event);
  run.handle(turnDone());
  assert.deepEqual(told, [noCommand]);
  for (const event of reply({ id: 'resp_2', text: 'Still planning.' })) run.handle(event);
  assert.equal(run.exit, 'no-commands');
  assert.equal(ended(), 1);
  const out = run.outcome();
  assert.deepEqual(out.transcript.map((entry) => entry.role), ['model', 'harness', 'model']);
  assert.equal(out.transcript[1].text, noCommand);
});

test('a call Codex answered itself (its arguments were not JSON) is kept with Codex\'s words, and the reply settles', async () => {
  const { run, sandbox } = start();
  run.handle(raw({ type: 'function_call', name: 'bash', arguments: '{"command": "ec', call_id: 'call_a' }));
  run.handle(call('call_b', 'echo 2'));
  run.handle(done());
  const pending = run.call({ id: 'call_b' });
  run.handle(raw({ type: 'function_call_output', call_id: 'call_a', output: 'failed to parse function arguments: EOF while parsing a string' }));
  await pending;
  assert.deepEqual(sandbox.ran, ['echo 2']);
  const results = run.outcome().transcript[1].results;
  assert.equal(results[0].by, 'codex');
  assert.match(results[0].text, /failed to parse/);
  assert.match(run.outcome().transcript[0].calls[0].error, /not valid JSON/);
});

test('arguments without a command string are answered as the loop answers them', async () => {
  const { run, sandbox } = start();
  run.handle(raw({ type: 'function_call', name: 'bash', arguments: '{"cmd":"ls"}', call_id: 'call_a' }));
  run.handle(done());
  const result = await run.call({ id: 'call_a' });
  assert.match(result.text, /^That call had no "command" string, so nothing was run\..*\n\[reply 1 of 3, minute 0 of 60\]$/s);
  assert.equal(result.isError, true);
  assert.deepEqual(sandbox.ran, []);
});

test('a refusal ends the run as refused', () => {
  const { run } = start();
  run.handle(raw({ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'No.' }] }));
  run.handle(done());
  assert.equal(run.exit, 'refused');
});

test('a failed turn is a ProviderError; the plan\'s usage limit says so', () => {
  const { run } = start();
  run.handle(turnDone('failed', { message: "You've hit your usage limit. Try again in 2 hours.", codexErrorInfo: 'usageLimitExceeded', additionalDetails: null }));
  assert.ok(run.failure instanceof ProviderError);
  assert.equal(run.failure.limit, true);
  assert.match(run.failure.message, /usage limit/);

  const other = start();
  other.run.handle(turnDone('failed', { message: 'model not found', codexErrorInfo: 'modelNotFound', additionalDetails: null }));
  assert.equal(other.run.failure.fatal, true);
});

test('a turn that ends with results still owed is a ProviderError, not an answer', () => {
  const { run } = start();
  for (const event of reply({ calls: [['call_a', 'echo 1']] })) run.handle(event);
  run.handle(turnDone());
  assert.ok(run.failure instanceof ProviderError);
});

test('the first request is checked: only our tool, no instructions, only our request', () => {
  const body = (extra = {}) => ({
    model: 'gpt-x',
    tools: [{ type: 'function', name: 'bash', description: tool.description, strict: false, parameters: tool.parameters }],
    parallel_tool_calls: true,
    reasoning: { effort: 'max' },
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Draw this.' }] }],
    client_metadata: { session_id: 'x' },
    prompt_cache_key: 'x',
    ...extra,
  });
  const clean = start();
  clean.run.request('https://chatgpt.com/backend-api/codex/responses', body());
  clean.run.request('https://chatgpt.com/backend-api/codex/responses', body({ tools: [] }));
  assert.equal(clean.run.failure, null);
  const out = clean.run.outcome();
  assert.equal(out.sent.requests, 2);
  assert.deepEqual(out.sent.first.input, [{ type: 'message', role: 'user', text: 'Draw this.' }]);
  assert.equal(out.sent.first.client_metadata, undefined);
  assert.equal(out.raw[0].type, 'request');

  const tools = start();
  tools.run.request('u', body({ tools: [...body().tools, { type: 'function', name: 'exec_command' }, { type: 'web_search' }] }));
  assert.match(tools.run.failure.message, /tools besides ours: exec_command, web_search/);
  assert.equal(tools.run.failure.fatal, true);

  const instructions = start();
  instructions.run.request('u', body({ instructions: 'You are Codex.' }));
  assert.match(instructions.run.failure.message, /instructions of its own/);

  const added = start();
  added.run.request('u', body({ input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions>' }] }, ...body().input] }));
  assert.match(added.run.failure.message, /more than our request: developer/);
});

test('Codex\'s trace lines give the request; nothing else is read from that log', () => {
  const line = '\x1b[2m2026-11-18T04:58:29Z\x1b[0m \x1b[35mTRACE\x1b[0m turn{model=x}: codex_http_client::transport: POST to https://chatgpt.com/backend-api/codex/responses: {"model":"x","input":[]}';
  assert.deepEqual(requestLine(line), { url: 'https://chatgpt.com/backend-api/codex/responses', body: { model: 'x', input: [] } });
  assert.equal(requestLine('codex_http_client::transport: POST to https://chatgpt.com/backend-api/codex/models: {}'), null);
  assert.equal(requestLine('WARN codex_core: something {"a":1}'), null);
});

test('over the WebSocket, the request is read from the frame Codex logs sending; a warm-up or compressed frame is not', () => {
  const frame = (json, { rsv1 = false } = {}) =>
    `2026-11-18T05:12:53Z TRACE tungstenite::protocol: Sending frame: Frame { encode_extensions: false, header: FrameHeader { is_final: true, rsv1: ${rsv1}, rsv2: false, rsv3: false, opcode: Data(Text), mask: Some([1, 2, 3, 4]) }, payload: b"${json.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/é/g, '\\xc3\\xa9')}" }`;
  const body = { model: 'gpt-x', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Draw a café\nwith "quotes" \\ slashes' }] }], tools: [] };
  assert.deepEqual(requestLine(frame(JSON.stringify({ type: 'response.create', ...body }))), { url: 'wss://chatgpt.com/backend-api/codex/responses', body });
  assert.equal(requestLine(frame(JSON.stringify({ type: 'response.create', generate: false, ...body }))), null);
  assert.deepEqual(requestLine(frame('{}', { rsv1: true })), { compressed: true });
  assert.equal(requestLine('TRACE tungstenite::protocol: Received message {"type":"response.created"}'), null);

  const { run } = start();
  run.request(null, null);
  assert.equal(run.failure, null);
  assert.deepEqual(run.outcome().sent, { requests: 1, first: null, images: 0, unread: 1 });
});

test('the catalog entry loses Codex\'s instructions, code mode, sub-agents, apply_patch and clock, and is not changed in place', () => {
  const live = {
    slug: 'gpt-x',
    tool_mode: 'code_mode_only',
    multi_agent_version: 'v2',
    apply_patch_tool_type: 'freeform',
    experimental_supported_tools: ['send_user_message_async', 'clock'],
    supports_search_tool: true,
    include_plugin_usage_instructions: true,
    base_instructions: 'You are Codex.',
    use_responses_lite: true,
    context_window: 272000,
    model_messages: { instructions_template: 'You are Codex, {{ personality }}', persistent_instructions: 'Be persistent.', token_budget: { enabled: false } },
  };
  const copy = structuredClone(live);
  const entry = catalogEntry(live);
  assert.deepEqual(live, copy);
  for (const key of ['tool_mode', 'multi_agent_version', 'apply_patch_tool_type']) assert.equal(key in entry, false);
  assert.deepEqual(entry.experimental_supported_tools, []);
  assert.equal(entry.supports_search_tool, false);
  assert.equal(entry.base_instructions, '');
  assert.equal(entry.model_messages.instructions_template, null);
  assert.equal(entry.model_messages.persistent_instructions, null);
  assert.deepEqual(entry.model_messages.token_budget, { enabled: false });
  assert.equal(entry.use_responses_lite, false);
  assert.equal(entry.supports_parallel_tool_calls, true);
  assert.equal(entry.context_window, 272000);
  const changes = catalogChanges(live);
  assert.deepEqual(changes.tool_mode, { was: 'code_mode_only', now: '(removed)' });
  assert.equal(changes['model_messages.instructions_template'].now, null);
  assert.equal(changes.context_window, undefined);
});

test('the config switches Codex\'s own tools off and carries nothing of the owner\'s', () => {
  const config = configFor({ model: 'gpt-x', effort: 'max', catalog: '/run/home/catalog.json' });
  for (const name of FEATURES_OFF) assert.match(config, new RegExp(`^${name} = false$`, 'm'));
  assert.match(config, /^model_reasoning_effort = "max"$/m);
  assert.match(config, /^model_reasoning_summary = "none"$/m);
  assert.match(config, /^approval_policy = "never"$/m);
  assert.match(config, /^web_search = "disabled"$/m);
  assert.match(config, /^include_environment_context = false$/m);
  assert.match(config, /^include_permissions_instructions = false$/m);
  assert.match(config, /\[agents\]\nenabled = false/);
  assert.doesNotMatch(config, /developer_instructions|mcp_servers|model_provider/);
  assert.match(configFor({ model: 'gpt-x', catalog: '/c', summaries: true }), /^model_reasoning_summary = "auto"$/m);
  assert.match(configFor({ model: 'gpt-x', catalog: '/c', provider: 'http://127.0.0.1:9/v1' }), /^model_provider = "stand-in"$/m);

  const params = threadParams({ model: 'gpt-x', cwd: '/run/work', tool });
  assert.deepEqual(params.dynamicTools, [{ type: 'function', name: 'bash', description: tool.description, inputSchema: tool.parameters }]);
  assert.equal(params.experimentalRawEvents, true);
  assert.equal(params.ephemeral, true);
  assert.equal(params.approvalPolicy, 'never');
});

test('the plan is at its limit when a window is used up or Codex says it is reached', () => {
  const window = (usedPercent) => ({ usedPercent, windowDurationMins: 300, resetsAt: null });
  assert.equal(atLimit({ rateLimitsByLimitId: { codex: { primary: window(51), secondary: window(24) } } }), null);
  assert.match(atLimit({ rateLimitsByLimitId: { codex: { primary: window(100), secondary: window(24) } } }), /300-minute window is used up/);
  assert.match(atLimit({ rateLimits: { primary: window(3), rateLimitReachedType: 'rate_limit_reached' } }), /limit is reached/);
  assert.equal(atLimit(null), null);
});

test('a response Codex lost and asks again for doesn\'t count against the time budget', async () => {
  let now = 0;
  const { run } = start(fakeSandbox(), limits, () => now);
  run.request('https://chatgpt.com/backend-api/codex/responses', null);
  now = 20 * 60000;
  run.handle({ method: 'error', params: { error: { message: 'Reconnecting... 1/5' }, willRetry: true } });
  now = 50 * 60000;
  run.request('https://chatgpt.com/backend-api/codex/responses', null);
  now = 55 * 60000;
  for (const event of reply({ calls: [['call_a', 'echo 1']] })) run.handle(event);
  const answer = await run.call({ id: 'call_a' });
  assert.match(answer.text, /minute 5 of 60\]$/);
  assert.equal(run.exit, null);
  const out = run.outcome();
  assert.equal(out.seconds, 300);
  assert.deepEqual(out.pausedSeconds, { retry: 3000 });
  assert.equal(out.wallSeconds, 3300);
});
