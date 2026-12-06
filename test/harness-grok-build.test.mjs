import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { session } from '../harness/claude-code.mjs';
import { AGENT, BUILT_INS, GROK_BUILD, authPath, config, drawWithGrokBuild, environment, flags, toolName } from '../harness/grok-build.mjs';
import { noCommand, tool } from '../harness/request.mjs';

const limits = { replies: 4, minutes: 60, commandSeconds: 120, outputChars: 10_000, misses: 2 };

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

/** Grok Build's events for one reply. `calls` are [id, name, input] triples. */
function reply({ id = 'msg_0', calls = [], stop = calls.length ? 'tool_use' : 'end_turn' }) {
  const wrap = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null });
  const events = [wrap({ type: 'message_start', message: { id, model: 'grok-4.7', usage: { input_tokens: 0, output_tokens: 0 } } })];
  calls.forEach(([callId, name, input], index) => {
    events.push(wrap({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: callId, name, input: {} } }));
    events.push(wrap({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }));
    events.push(wrap({ type: 'content_block_stop', index }));
  });
  events.push(wrap({ type: 'message_delta', delta: { stop_reason: stop }, usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 } }));
  events.push(wrap({ type: 'message_stop' }));
  return events;
}

const init = (extra = {}) => ({ type: 'system', subtype: 'init', tools: ['search_tool', 'use_tool', 'vb__bash'], mcp_servers: [{ name: 'vb', status: 'pending' }], apiKeySource: 'oauth', model: 'grok-4.7', ...extra });
const answered = (id, content = 'found') => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });

function start(sandbox = fakeSandbox(), budget = limits) {
  const said = [];
  let ended = 0;
  const run = session({ tool, sandbox, limits: budget, say: (text) => said.push(text), end: () => (ended += 1), agent: GROK_BUILD });
  return { run, said, sandbox, ended: () => ended };
}

test('a lookup reply is not a miss, and a call through use_tool runs as ours', async () => {
  const { run, sandbox, said } = start(fakeSandbox(), { ...limits, misses: 1 });
  run.handle(init());
  for (const event of reply({ calls: [['call-0', 'search_tool', { query: 'vb bash' }]] })) run.handle(event);
  run.handle(answered('call-0'));
  assert.equal(run.exit, null);
  for (const event of reply({ id: 'msg_1', calls: [['call-1', 'use_tool', { tool_name: 'vb__bash', tool_input: { command: 'echo hi' } }]] })) run.handle(event);
  // Grok Build's MCP calls carry no tool_use id: matched by the command.
  const result = await run.call({ id: null, input: { command: 'echo hi' } });
  assert.match(result.text, /ran echo hi\n\[reply 2 of 4, minute 0 of 60\]$/);
  assert.deepEqual(sandbox.ran, ['echo hi']);

  const out = run.outcome();
  assert.equal(out.replies, 2);
  assert.deepEqual(out.transcript[0].calls, []);
  assert.match(out.transcript.find((entry) => entry.by === 'grok-build' && entry.role === 'harness').text, /search_tool/);
  assert.deepEqual(out.transcript.find((entry) => entry.role === 'model' && entry.calls.length).calls, [{ id: 'call-1', command: 'echo hi' }]);
  assert.deepEqual(said, []);
});

test('our tool called directly, and submit ends the run', async () => {
  const { run, ended } = start(fakeSandbox({ submit: { submitted: true } }));
  run.handle(init());
  for (const event of reply({ calls: [['call-0', 'vb__bash', { command: 'submit' }]] })) run.handle(event);
  await run.call({ id: null, input: { command: 'submit' } });
  assert.equal(run.exit, 'submitted');
  assert.equal(ended(), 1);
});

test('lookups count against the budget of replies', () => {
  const { run } = start(fakeSandbox(), { ...limits, replies: 1 });
  run.handle(init());
  for (const event of reply({ calls: [['call-0', 'search_tool', { query: 'bash' }]] })) run.handle(event);
  assert.equal(run.exit, null);
  run.handle(answered('call-0'));
  assert.equal(run.exit, 'replies');
});

test('a reply with no call at all is told so, and use_tool for another tool is left to Grok Build', () => {
  const { run, said } = start();
  run.handle(init());
  for (const event of reply({ calls: [['call-0', 'use_tool', { tool_name: 'x_search', tool_input: {} }]] })) run.handle(event);
  run.handle(answered('call-0', 'no such tool'));
  assert.equal(run.outcome().transcript[0].calls.length, 0);
  for (const event of reply({ id: 'msg_1' })) run.handle(event);
  run.handle({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn' });
  assert.deepEqual(said, [noCommand]);
});

test('the run stops at once on an API key or a tool that is not ours', () => {
  const key = start();
  key.run.handle(init({ apiKeySource: 'XAI_API_KEY' }));
  assert.match(key.run.failure.message, /Grok Build used an API key/);
  assert.equal(key.run.failure.fatal, true);

  const extra = start();
  extra.run.handle(init({ tools: ['search_tool', 'use_tool', 'vb__bash', 'run_terminal_command'] }));
  assert.match(extra.run.failure.message, /tools besides ours: run_terminal_command/);

  const none = start();
  none.run.handle(init({ mcp_servers: [] }));
  assert.match(none.run.failure.message, /didn't get our tool/);
});

test('the flags, config and environment keep the plan and take the rest away', () => {
  const args = flags({ model: 'grok-4.7', effort: 'xhigh', limits, agentFile: '/h/a.md', promptFile: '/h/p.txt', cwd: '/h/work', sessionId: 'abc' });
  assert.deepEqual(args.slice(0, 2), ['--session-id', 'abc']);
  assert.equal(args[args.indexOf('--disallowed-tools') + 1], BUILT_INS.join(','));
  assert.equal(args[args.indexOf('--max-turns') + 1], '5');
  assert.equal(args[args.indexOf('--reasoning-effort') + 1], 'xhigh');
  for (const flag of ['--verbatim', '--always-approve', '--no-subagents', '--no-plan', '--no-memory', '--disable-web-search', '--include-partial-messages']) assert.ok(args.includes(flag), flag);
  assert.deepEqual(flags({ model: 'm', limits, agentFile: 'a', promptFile: 'p', cwd: 'c', sessionId: 'abc', resume: true }).slice(0, 2), ['--resume', 'abc']);
  for (const name of ['run_terminal_command', 'read_file', 'write', 'search_replace', 'x_search', 'Agent']) assert.ok(BUILT_INS.includes(name), name);

  const toml = config({ mcpUrl: 'http://127.0.0.1:1/mcp/x', limits });
  assert.match(toml, /\[mcp_servers\.vb\]\nurl = "http:\/\/127\.0\.0\.1:1\/mcp\/x"\ntool_timeout_sec = 240\nexpose_image_base64 = false/);
  assert.match(AGENT, /promptMode: full/);
  assert.ok(AGENT.endsWith('---\n'));

  const env = environment({ home: '/tmp/h' }, { PATH: '/bin', HOME: '/users/u', XAI_API_KEY: 'k', GROK_HOME: '/elsewhere', GROK_MODEL: 'x' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/tmp/h', GROK_HOME: '/tmp/h', GROK_AUTH_PATH: '/elsewhere/auth.json', GROK_MEMORY: '0', GROK_DISABLE_AUTOUPDATER: '1', GROK_MAX_MCP_OUTPUT_BYTES: '50000000' });
  assert.equal(authPath({ GROK_AUTH_PATH: '/a/auth.json' }), '/a/auth.json');
  assert.equal(toolName(tool), 'vb__bash');
});

test('a call is run before its reply has ended, as Grok Build makes it', async () => {
  const { run, sandbox, ended } = start(fakeSandbox({ submit: { submitted: true } }));
  run.handle(init());
  const events = reply({ calls: [['call-0', 'use_tool', { tool_name: 'vb__bash', tool_input: { command: 'submit' } }]] });
  for (const event of events.slice(0, -2)) run.handle(event);
  const result = await run.call({ id: null, input: { command: 'submit' } });
  assert.match(result.text, /\[reply 1 of 4, minute 0 of 60\]/);
  assert.deepEqual(sandbox.ran, ['submit']);
  assert.equal(run.exit, null);
  for (const event of events.slice(-2)) run.handle(event);
  assert.equal(run.exit, 'submitted');
  assert.equal(ended(), 1);
  assert.equal(run.outcome().transcript[1].results.length, 1);
});

test('the folder Grok Build names to the model leads to /work in the sandbox', async () => {
  // Grok 4.7's chess-knight (5 December 2026) was saved to the folder Grok Build
  // named, not /work, and lost. A stand-in grok writes down its arguments and quits.
  const dir = await mkdtemp(join(tmpdir(), 'vb-grok-test-'));
  const argsFile = join(dir, 'args');
  const bin = join(dir, 'grok');
  await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsFile)}\nexit 3\n`);
  await chmod(bin, 0o755);
  const aliased = [];
  const sandbox = { ...fakeSandbox(), alias: async (path) => aliased.push(path), read: async () => null };
  const before = process.env.GROK_BIN;
  process.env.GROK_BIN = bin;
  try {
    await assert.rejects(drawWithGrokBuild({ model: 'grok-4.7', effort: 'xhigh', text: 'Draw.', tool, sandbox, limits }), /Grok Build/);
  } finally {
    if (before === undefined) delete process.env.GROK_BIN;
    else process.env.GROK_BIN = before;
  }
  const args = (await readFile(argsFile, 'utf8')).split('\n');
  const cwd = args[args.indexOf('--cwd') + 1];
  assert.match(cwd, /vb-grok-.*\/work$/);
  assert.deepEqual(aliased, [cwd]);
  await rm(dir, { recursive: true, force: true });
});
