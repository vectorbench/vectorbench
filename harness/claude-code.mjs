// The Anthropic models with tools on the owner's Claude subscription: Claude
// Code's headless mode asks the model, and the one tool is ours, served from
// this process over MCP, so the model gets the same request, the same tool,
// the same sandbox and the same budget as harness/loop.mjs gives the others.
//
// Why an MCP server inside this process (HTTP on 127.0.0.1, a free port, a
// random path) and not one Claude Code spawns: everything the budget needs is
// here already. The runner reads Claude Code's stream-json output, so it sees
// every reply as it ends; the tool call arrives with the id of the tool_use
// block it answers (`_meta["claudecode/toolUseId"]`), so each result carries
// the right reply number, and the run can be stopped between a reply's last
// result and the next request.
//
// The model sees the tool as `mcp__vb__bash` (Claude Code prefixes MCP tools
// with `mcp__<server>__`), with our description and input schema. Claude
// Code's own tools, settings, hooks, skills, CLAUDE.md files, memory and
// other MCP servers are all switched off; the init event, kept as the first
// line of `raw`, records what the session actually had.
//
// What Claude Code still sends that our loop does not (seen on 2.1.325 by
// logging its requests): a short system prompt of its own ("You are a Claude
// agent, built on Anthropic's Claude Agent SDK." and a billing line, which a
// subscription request has to carry), a system-reminder before our request
// with the account's email address, and a system turn after it with the
// working directory (an empty temp folder), platform, OS, the model's name
// and today's date. If a reply hits the output cap, Claude Code asks the
// model to resume in its own words.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderError } from '../src/model-apis.js';
import { budgetClock, budgetLine, budgetWatchdog, resultText, timeSpent } from './loop.mjs';
import { cutOff, noCommand } from './request.mjs';

const SERVER = 'vb';
const ENDED = { tool_use: 'calls', end_turn: 'complete', refusal: 'refused' };
// A tool call is answered only once stdout has shown its reply whole; this
// long for the pipe to catch up is far more than it ever needs.
const CATCH_UP_MS = 60_000;
// How far past the time budget a run may go (a long last reply, retries)
// before it is taken for stuck.
const GRACE_MINUTES = 30;

/** The plan's weekly use as Claude Code last reported it (0..1), for every run in this process. */
export const plan = { weeklyUse: 0, ceiling: Number(process.env.CLAUDE_USAGE_CEILING ?? 0.9) };

/** The name the model calls our tool by. */
export const toolName = (tool) => `mcp__${SERVER}__${tool.name}`;

/** What the Messages adapter makes of a reply's usage: input includes what the cache held and took. */
function usageOf(counts = {}) {
  const cached = counts.cache_read_input_tokens ?? 0;
  return {
    input: (counts.input_tokens ?? 0) + (counts.cache_creation_input_tokens ?? 0) + cached,
    output: counts.output_tokens ?? 0,
    cached,
    reasoning: counts.output_tokens_details?.thinking_tokens ?? 0,
  };
}

/** A call's arguments read as strictly as harness/adapters/messages.mjs reads them. */
function readArguments(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    return { error: 'The arguments of that call were not a JSON object, so nothing was run. The tool takes {"command": "..."}.' };
  if (typeof input.command !== 'string') return { error: 'That call had no "command" string, so nothing was run. The tool takes {"command": "..."}.' };
  return { command: input.command };
}

/**
 * What differs between the agents that speak this stream format. Claude Code
 * is the default; harness/grok-build.mjs passes its own.
 */
const CLAUDE_CODE = {
  by: 'claude-code',
  name: 'Claude Code',
  /** The tools a session may offer the model. */
  allowed: (tool) => [toolName(tool)],
  /** Whether our tool has to be in the session's first list of tools. */
  listsOurTool: true,
  /** Whether `apiKeySource` says the plan pays, not a key. */
  onPlan: (source) => !source || source === 'none',
  /** A tool_use block's arguments for our tool, or null when the call is one the agent answers itself. */
  unwrap: (block, input) => input,
  /** Whether the agent runs a call as soon as its block is whole, before the reply has ended. */
  eager: false,
};

/**
 * One run's state, fed the agent's stream-json events (`handle`) and our
 * tool's calls (`call`). It decides when the run is over, the way loop.mjs
 * does, and calls `end()` once when it is; `say(text)` sends a user message.
 */
export function session({ tool, sandbox, limits, say, end, clock = Date.now, agent = CLAUDE_CODE }) {
  const budget = budgetClock({ now: clock });
  let resumeRetry = null; // set while the agent waits to ask the API again
  const replies = [];
  const owners = new Map(); // tool_use id → its reply
  const raw = [];
  const waiters = new Set();
  let current = null;
  let init = null;
  let misses = 0;
  let looks = 0;
  let submitted = false;
  let exit = null;
  let failure = null;
  let commands = Promise.resolve(); // one command at a time, in the order called

  const poke = () => {
    for (const waiter of waiters) waiter();
  };

  const finish = (how) => {
    if (exit || failure) return;
    exit = how;
    poke();
    end();
  };

  const fail = (error) => {
    if (exit || failure) return;
    failure = error;
    poke();
    end();
  };

  // The loop's check before it asks again.
  const overBudget = () => {
    if (replies.length >= limits.replies) finish('replies');
    else if (budget.elapsed() >= limits.minutes * 60000) finish('time');
    return Boolean(exit);
  };

  // Every call of a finished reply has its result: where the loop would ask again.
  const settle = (reply) => {
    if (exit || failure || !reply.stopped) return;
    // A reply that only used the agent's own tools: the agent asks again once they are answered.
    if (!reply.calls.length && reply.own.length && reply.own.every((id) => reply.results.has(id))) return void overBudget();
    if (!reply.calls.length) return;
    if (reply.calls.some((call) => !reply.results.has(call.id))) return;
    if (submitted) finish('submitted');
    else overBudget();
  };

  function started(message) {
    resumeRetry?.();
    resumeRetry = null;
    if (exit || failure) return;
    // Claude Code asked again after the budget was spent: we were too slow to stop it.
    if (replies.length >= limits.replies) {
      raw.push({ type: 'harness', text: `stopped a request past the budget (${message.id})` });
      finish('replies');
      return;
    }
    current = { n: replies.length + 1, id: message.id ?? null, model: message.model ?? null, began: budget.elapsed(), blocks: [], json: [], stop: null, counts: message.usage ?? {}, calls: [], uses: [], own: [], results: new Map(), notes: [], stopped: false };
    replies.push(current);
  }

  // The call a tool_use block makes of our tool, or null when the agent answers it itself.
  function callOf(reply, index) {
    const block = reply.blocks[index];
    let input = block.input ?? {};
    if (reply.json[index]) {
      try {
        input = JSON.parse(reply.json[index]);
      } catch {
        block.partial_json = reply.json[index];
        return { id: block.id, error: `The arguments of that call were not valid JSON, so nothing was run. They began: ${reply.json[index].slice(0, 200)}` };
      }
    }
    block.input = input;
    const ours = agent.unwrap(block, input, tool);
    if (ours === null) return null;
    const read = readArguments(ours);
    return read.error ? { id: block.id, error: read.error } : { id: block.id, command: read.command };
  }

  // An eager agent calls us when the block is whole: the call is known then, with the reply still open.
  function blockEnded(reply, index) {
    if (!agent.eager || reply.blocks[index]?.type !== 'tool_use') return;
    const call = callOf(reply, index);
    if (!call) return;
    reply.all = [...(reply.all ?? []), call];
    reply.calls = reply.all;
    reply.budget ??= budgetLine(reply.n, 0, limits, budget.elapsed());
    poke();
  }

  function stopped(reply) {
    reply.stopped = true;
    reply.at = new Date(clock()).toISOString();
    reply.ended = ENDED[reply.stop] ?? 'truncated';
    reply.budget ??= budgetLine(reply.n, 0, limits, budget.elapsed());
    const calls = [];
    reply.own = [];
    reply.blocks.forEach((block, index) => {
      if (block?.type !== 'tool_use') return;
      const call = callOf(reply, index);
      if (call) calls.push(call);
      else reply.own.push(block.id);
    });
    reply.uses = calls.map((call) => call.id);
    reply.all = calls;
    // As in the Messages adapter: only a reply that stopped to call the tool has calls to run.
    reply.calls = reply.ended === 'calls' ? calls : [];
    raw.push({ type: 'reply', id: reply.id, model: reply.model, stop_reason: reply.stop, usage: reply.counts, content: reply.blocks.filter(Boolean) });

    if (reply.ended === 'refused') return finish('refused');
    if (reply.ended === 'truncated')
      reply.notes.push({ role: 'harness', by: agent.by, text: `The reply hit the output cap. ${agent.name} goes on with such a turn itself, asking the model in its own words to resume.` });
    if (reply.own.length) reply.notes.push({ role: 'harness', by: agent.by, text: `This reply used ${agent.name}'s own tools (${reply.blocks.filter((block) => reply.own.includes(block?.id)).map((block) => block.name).join(', ')}), which ${agent.name} answered itself.` });
    if (reply.calls.length) misses = 0;
    // A reply spent on the agent's own tools ran no command, but it is not a reply without a call.
    else if (reply.own.length && reply.ended === 'calls') poke();
    else if (++misses >= limits.misses) return finish('no-commands');
    poke();
    settle(reply);
  }

  function streamed(event) {
    if (event.type === 'message_start') return started(event.message ?? {});
    const reply = current;
    if (!reply || reply.stopped) return;
    if (event.type === 'content_block_start') {
      reply.blocks[event.index] = { ...event.content_block };
      if (event.content_block?.type === 'tool_use') {
        owners.set(event.content_block.id, reply);
        poke();
      }
    } else if (event.type === 'content_block_delta') {
      const block = reply.blocks[event.index];
      const delta = event.delta ?? {};
      if (!block) return;
      if (delta.type === 'text_delta') block.text = (block.text ?? '') + delta.text;
      else if (delta.type === 'thinking_delta') block.thinking = (block.thinking ?? '') + delta.thinking;
      else if (delta.type === 'signature_delta') block.signature = delta.signature;
      else if (delta.type === 'input_json_delta') reply.json[event.index] = (reply.json[event.index] ?? '') + delta.partial_json;
    } else if (event.type === 'content_block_stop') {
      blockEnded(reply, event.index);
    } else if (event.type === 'message_delta') {
      if (event.delta?.stop_reason) reply.stop = event.delta.stop_reason;
      const counted = Object.entries(event.usage ?? {}).filter(([, value]) => value != null);
      reply.counts = { ...reply.counts, ...Object.fromEntries(counted) };
    } else if (event.type === 'message_stop') {
      stopped(reply);
    }
  }

  // The turn is over: Claude Code waits for the next user message.
  function turnEnded(result) {
    raw.push({ type: 'result', subtype: result.subtype, is_error: result.is_error, stop_reason: result.stop_reason, num_turns: result.num_turns, duration_ms: result.duration_ms, usage: result.usage, result: result.result });
    if (exit || failure) return;
    const last = replies.at(-1);
    if (result.is_error || result.subtype !== 'success') {
      if (result.subtype === 'error_max_turns' && replies.length >= limits.replies) return finish('replies');
      const why = result.result || (result.errors ?? []).join('; ') || result.subtype || 'no answer';
      return fail(new ProviderError(`${agent.name}: ${why}`, { fatal: /authenticate|log ?in|signed in|time limit|usage limit/i.test(why) }));
    }
    if (!last || last.calls.length) return fail(new ProviderError(`${agent.name} ended the turn before the reply's results were back (${result.stop_reason ?? result.subtype})`));
    if (overBudget()) return;
    last.said = last.ended === 'truncated' ? cutOff : noCommand;
    say(last.said);
  }

  // Results Claude Code made itself, without calling us (a call it refused to pass on, say).
  function answeredByClaudeCode(message) {
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (block.type !== 'tool_result') continue;
      const reply = owners.get(block.tool_use_id);
      if (!reply || reply.results.has(block.tool_use_id)) continue;
      const content = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : (block.content ?? []);
      reply.results.set(block.tool_use_id, {
        id: block.tool_use_id,
        by: agent.by,
        text: content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'),
        images: content.filter((part) => part.type === 'image').map((part) => ({ mime: part.source?.media_type, data: part.source?.data })),
      });
      settle(reply);
    }
  }

  /** Waits until `find()` returns something, the run is over, or `ms` pass. */
  function until(find, ms) {
    const found = find();
    if (found || exit || failure) return Promise.resolve(found);
    return new Promise((done) => {
      const waiter = () => {
        const value = find();
        if (!value && !exit && !failure) return;
        waiters.delete(waiter);
        clearTimeout(timer);
        done(value);
      };
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        done(find());
      }, ms);
      waiters.add(waiter);
    });
  }

  return {
    get exit() {
      return exit;
    },
    get failure() {
      return failure;
    },
    fail,
    /** The run's budget clock (loop.mjs budgetClock). */
    budget,

    /** One stream-json event from Claude Code's stdout. */
    handle(event) {
      if (event.parent_tool_use_id) return;
      if (event.type === 'system' && event.subtype === 'init') {
        init = {
          model: event.model,
          tools: event.tools,
          mcp_servers: event.mcp_servers,
          apiKeySource: event.apiKeySource,
          permissionMode: event.permissionMode,
          slash_commands: event.slash_commands,
          skills: event.skills,
          agents: event.agents,
          plugins: event.plugins,
          output_style: event.output_style,
          claude_code_version: event.claude_code_version,
        };
        raw.unshift({ type: 'session', init });
        if (!agent.onPlan(event.apiKeySource))
          return fail(new ProviderError(`${agent.name} used an API key (${event.apiKeySource}), not the subscription`, { fatal: true }));
        const allowed = agent.allowed(tool);
        const extra = (event.tools ?? []).filter((name) => !allowed.includes(name));
        if (extra.length) return fail(new ProviderError(`${agent.name} offered the model tools besides ours: ${extra.join(', ')}`, { fatal: true }));
        const status = (event.mcp_servers ?? []).find((server) => server.name === SERVER)?.status ?? 'missing';
        if (agent.listsOurTool ? !(event.tools ?? []).includes(toolName(tool)) : status === 'missing')
          return fail(new ProviderError(`${agent.name} didn't get our tool (MCP server ${status})`));
      } else if (event.type === 'stream_event') {
        streamed(event.event ?? {});
      } else if (event.type === 'user') {
        answeredByClaudeCode(event.message);
      } else if (event.type === 'result') {
        turnEnded(event);
      } else if (event.type === 'rate_limit_event') {
        const weekly = event.rate_limit_info?.unifiedWindows?.seven_day;
        if (weekly?.utilization != null) plan.weeklyUse = weekly.utilization;
        raw.push(event);
      } else if (event.type === 'system' && event.subtype !== 'status') {
        // Retries, compaction and anything else Claude Code did on its own, for the record.
        raw.push(event);
        // A request that failed and will be made again: a reply it cut short, and the wait, don't count.
        if (event.subtype === 'api_retry' && !resumeRetry) {
          if (current && !current.stopped) budget.add('retry', budget.elapsed() - current.began);
          resumeRetry = budget.pause('retry');
        }
        if (event.subtype === 'compact_boundary') current?.notes.push({ role: 'harness', by: agent.by, text: `${agent.name} compacted the conversation here.` });
      }
    },

    /**
     * One call of our tool, as Claude Code passed it on: the tool_use id (from
     * `_meta`) and the arguments. Resolves to the result to send back:
     * { text, images, isError }.
     */
    async call({ id, input }) {
      // Wait for stdout to show the whole reply the call belongs to.
      const read = readArguments(input);
      // Without an id (an older Claude Code), the first unanswered call with the same command.
      const unanswered = (r) => r.all?.find((c) => !r.results.has(c.id) && c.command === read.command);
      const reply = await until(() => {
        const owner = id ? owners.get(id) : replies.findLast((r) => (r.stopped || agent.eager) && unanswered(r));
        return owner?.stopped || (agent.eager && owner) ? owner : null;
      }, CATCH_UP_MS);
      if (!reply) return { text: 'Not run: the harness could not match this call to a reply.', images: [], isError: true };
      const useId = id ?? unanswered(reply).id;

      const job = commands.then(async () => {
        let result;
        if (!reply.calls.some((call) => call.id === useId)) result = { text: cutOff, images: [] };
        else if (submitted) result = { text: 'Not run: the drawing was already submitted.', images: [] };
        else if (exit || failure) result = { text: 'Not run: the run is over.', images: [] };
        else if (read.error) result = { text: `${read.error}\n[${reply.budget}]`, images: [], isError: true };
        else {
          const done = await sandbox.run(read.command);
          looks += done.images.length;
          if (done.submitted) submitted = true;
          result = { text: resultText(done, reply.budget, limits), images: done.images };
        }
        reply.results.set(useId, { id: useId, text: result.text, images: result.images });
        // May end the run: then Claude Code is stopped before it reads this result.
        settle(reply);
        return result;
      });
      commands = job.catch(() => {});
      try {
        return await job;
      } catch (error) {
        fail(error);
        return { text: `Not run: ${error.message}`, images: [], isError: true };
      }
    },

    /** Everything draw() in loop.mjs returns, less the drawing. */
    outcome() {
      const usage = { input: 0, output: 0, cached: 0, reasoning: 0, cost: null };
      const transcript = [];
      for (const reply of replies) {
        const counted = usageOf(reply.counts);
        for (const key of Object.keys(counted)) usage[key] += counted[key];
        transcript.push({
          role: 'model',
          id: reply.id,
          ended: reply.ended ?? 'truncated',
          text: reply.blocks.filter((block) => block?.type === 'text').map((block) => block.text).join(''),
          calls: reply.calls,
          usage: counted,
          at: reply.at ?? null,
        });
        const answered = reply.uses.filter((use) => reply.results.has(use) || reply.calls.some((call) => call.id === use));
        if (answered.length)
          transcript.push({ role: 'results', results: answered.map((use) => reply.results.get(use) ?? { id: use, text: 'Not run: the run ended first.', images: [] }) });
        transcript.push(...reply.notes);
        if (reply.said) transcript.push({ role: 'harness', text: reply.said });
      }
      return {
        exit,
        replies: replies.length,
        looks,
        ...timeSpent(budget),
        usage,
        responseIds: replies.map((reply) => reply.id).filter(Boolean),
        servedModel: replies.findLast((reply) => reply.model)?.model ?? null,
        transcript,
        raw,
        init,
      };
    },
  };
}

/**
 * Answers one JSON-RPC message from Claude Code's MCP client: the handshake,
 * the list with our one tool, and its calls. Returns the response, or null
 * for a notification.
 */
export async function answerRpc(message, { tool, call }) {
  if (message?.id === undefined || message.id === null) return null;
  const reply = (result) => ({ jsonrpc: '2.0', id: message.id, result });
  const error = (code, text) => ({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });
  switch (message.method) {
    case 'initialize':
      return reply({ protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '1' } });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: [{ name: tool.name, description: tool.description, inputSchema: tool.parameters }] });
    case 'tools/call': {
      if (message.params?.name !== tool.name) return error(-32602, `There is no tool "${message.params?.name}".`);
      const result = await call({ id: message.params?._meta?.['claudecode/toolUseId'] ?? null, input: message.params?.arguments ?? {} });
      return reply({
        content: [
          ...(result.text ? [{ type: 'text', text: result.text }] : []),
          ...(result.images ?? []).map((image) => ({ type: 'image', data: image.data, mimeType: image.mime })),
        ],
        ...(result.isError && { isError: true }),
      });
    }
    default:
      return error(-32601, `Method not found: ${message.method}`);
  }
}

/** Serves our tool to one Claude Code process: 127.0.0.1, a free port, a path no one else knows. */
export async function serve(handler) {
  const path = `/mcp/${randomBytes(16).toString('hex')}`;
  const server = createServer(async (request, response) => {
    if (request.url !== path) return response.writeHead(404).end();
    // No server-to-client stream: everything is answered in the POST it came in.
    if (request.method !== 'POST') return response.writeHead(405, { allow: 'POST' }).end();
    let body = '';
    for await (const chunk of request) body += chunk;
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
    }
    const answer = await handler(message);
    if (!answer) return response.writeHead(202).end();
    if (!response.destroyed) response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  // A command may run for minutes; the request must not time out under it.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  await new Promise((done, failed) => server.once('error', failed).listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}${path}`,
    close: () => {
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections();
      return closed;
    },
  };
}

/** The environment Claude Code runs in: ours, less anything that would change who pays or what it sends. */
export function environment({ maxOutputTokens, limits }, from = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(from)) {
    // Keys, base URLs and a parent Claude Code's own settings (this may run
    // inside a Claude Code session) all stay out; a subscription token stays in.
    if (/^(ANTHROPIC_|CLAUDE|MCP_|ENABLE_|DISABLE_|MAX_MCP_)/.test(name) && name !== 'CLAUDE_CODE_OAUTH_TOKEN' && name !== 'CLAUDE_CONFIG_DIR') continue;
    env[name] = value;
  }
  return {
    ...env,
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
    // One command at a time, in order, as loop.mjs runs them.
    CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY: '1',
    // Long enough for a command that runs to its limit, and the collection after it.
    MCP_TOOL_TIMEOUT: String((limits.commandSeconds + 120) * 1000),
    // Every image `view` made reaches the model, however many one command makes.
    MAX_MCP_OUTPUT_TOKENS: '1000000',
    // No compaction, no tool search, no advisor, no reminders or memory, no
    // retry or fallback model after a refusal: the conversation is ours alone.
    DISABLE_AUTO_COMPACT: '1',
    ENABLE_TOOL_SEARCH: 'false',
    CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1',
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_REFUSAL_RETRY: '1',
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

/** Claude Code's flags: as bare as it allows, with our tool as its only one. */
export function flags({ model, effort, limits, tool, mcpUrl }) {
  return [
    '-p', '--model', model, ...(effort ? ['--effort', effort] : []),
    '--system-prompt', '', '--tools', '', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url: mcpUrl } } }),
    '--allowedTools', toolName(tool),
    // A backstop only: the run is stopped by its own count of replies first.
    '--max-turns', String(limits.replies + 1),
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  ];
}

/**
 * Runs one drawing through Claude Code. Returns what draw() in loop.mjs
 * returns, plus `route`. Throws ProviderError when the run isn't an answer.
 */
export async function drawWithClaudeCode({ model, effort, maxOutputTokens, text, tool, sandbox, limits }) {
  if (plan.weeklyUse >= plan.ceiling)
    throw new ProviderError(`the Claude plan is at ${Math.round(plan.weeklyUse * 100)}% of its weekly limit (ceiling ${Math.round(plan.ceiling * 100)}%)`);

  // An empty folder of its own: Claude Code tells the model its working directory.
  const cwd = await mkdtemp(join(tmpdir(), 'vb-claude-'));
  let child = null;
  let stopping = false;
  const stop = () => {
    if (stopping || !child) return;
    stopping = true;
    child.stdin.end();
    child.kill('SIGTERM');
    setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), 5000).unref();
  };
  const send = (said) => child?.stdin.writable && child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: said } }) + '\n');

  const run = session({ tool, sandbox, limits, say: send, end: stop });
  const server = await serve((message) => answerRpc(message, { tool, call: run.call }));
  const cancelWatchdog = budgetWatchdog(run.budget, (limits.minutes + GRACE_MINUTES) * 60000, () => run.fail(new ProviderError(`Claude Code was still going ${GRACE_MINUTES} minutes past the time budget`)));

  let stderr = '';
  let closed;
  try {
    closed = await new Promise((done) => {
      try {
        child = spawn('claude', flags({ model, effort, limits, tool, mcpUrl: server.url }), {
          cwd,
          env: environment({ maxOutputTokens, limits }),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        run.fail(new ProviderError(`couldn't start claude: ${error.message}`, { fatal: true }));
        return done({});
      }
      let pending = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        pending += chunk;
        let newline;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (!line.trim()) continue;
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          try {
            run.handle(event);
          } catch (error) {
            run.fail(error);
          }
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-20_000)));
      child.stdin.on('error', () => {});
      child.on('error', (error) => run.fail(new ProviderError(`couldn't start claude: ${error.message}`, { fatal: true })));
      child.on('close', (code, signal) => done({ code, signal }));
      send(text);
    });
  } finally {
    cancelWatchdog();
    run.budget.stop();
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  }

  if (run.failure) throw run.failure;
  if (!run.exit) {
    const why = stderr.trim().split('\n').slice(-3).join(' ') || `it exited (${closed.signal ?? closed.code}) before the run was over`;
    throw new ProviderError(`Claude Code: ${why}`, { fatal: /authenticate|log ?in|not logged/i.test(why) });
  }

  const svg = await sandbox.read('drawing.svg');
  const { init, ...result } = run.outcome();
  return { ...result, svg, route: { via: 'claude-code', style: 'claude-code', url: 'https://api.anthropic.com/v1/messages' } };
}
