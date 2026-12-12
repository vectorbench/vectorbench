// The OpenAI models with tools on the owner's ChatGPT subscription: Codex CLI
// asks the model, and the one tool is ours, so the model gets the same
// request, the same tool, the same sandbox and the same budget as
// harness/loop.mjs gives it through the API. The model of this file is
// harness/claude-code.mjs, which does the same for Claude Code.
//
// What the model has (Codex 0.169.1, 18 November 2026): one tool, `bash`,
// a plain function with our description and schema, and nothing else. No
// instructions are sent at all, and the input is our request alone, then the
// model's own items, our results and the loop's "That reply ran no command"
// messages. Seen in the requests Codex sent to a stand-in for the Responses
// API, over HTTP and over a WebSocket, with this config and the live
// catalog entry for gpt-6.2-sol, and on ChatGPT in the probe's first reply:
// 215 input tokens for the probe's request and the tool, where Codex's own
// instructions for gpt-6.2-sol are 27,750 characters. Every run also reads
// the first request Codex sends from its log and checks it (`request`: the
// run fails if Codex offers another tool, sends instructions or adds a
// message); a frame it can't read (compressed) is counted in the session
// record as `requestsUnread`, not taken as checked. Nothing was left that
// Codex can't switch off. With the
// catalog entry as ChatGPT gives it (seen with gpt-6.1-terra's; gpt-6.2-sol's
// says the same and lists more experimental tools), Codex, `codex exec` as
// much as the app-server, gives the model one JavaScript `exec` tool with
// every other tool inside it (the shell, apply_patch, goals, MCP tools),
// beside sub-agent, clock (sleep) and request_user_input tools, and its
// own instructions as a developer message; with the config alone and not
// the catalog change, the clock's curr_time stayed.
//
// Pictures reach the model: in the probe it wrote back the number in the
// picture `view` showed it and described its own drawing, and Codex's
// record of what it sent has both pictures in the results, byte for byte,
// with no `detail` (as loop.mjs sends them).
//
// What Codex sends that loop.mjs does not:
// - Settings: `text.verbosity` "medium" (the API's default, set here; the
//   catalog's is "low"); `store: false` with the model's encrypted reasoning
//   sent back in each request (the API runs chain stored responses
//   instead); `prompt_cache_key` and `client_metadata` (Codex's session,
//   turn and installation ids); `strict: false` on the tool. No
//   `max_output_tokens`: the API runs ask for 128,000, here ChatGPT's cap
//   applies. Over the WebSocket, a warm-up message (`generate: false`)
//   before the first request, which asks the model nothing.
// - Results: one with only text goes as a plain string, one with pictures
//   as text and image parts (loop.mjs always sends parts).
// - A call whose arguments are not JSON is answered by Codex itself
//   ("failed to parse function arguments: ..."), not in the loop's words;
//   the transcript marks that result `by: 'codex'`.
// - No compaction (its threshold is set out of reach); if Codex compacts
//   anyway the transcript says so, as claude-code.mjs does.
// - Codex retries a dropped stream itself; the retry is in `raw` as an
//   `error` notification, and only a response that ends counts as a reply.
//
// Which Codex: the catalog ChatGPT gives a Codex depends on its version.
// 0.154.0 (on PATH here) lists no GPT-6.1 or 6.2 model; 0.169.1 (in
// ~/.cache/vectorbench/codex-cli, which the queue runs through CODEX_BIN)
// does. A model the catalog doesn't list fails the run, rather
// than run on Codex's fallback settings.
//
// How it runs. `codex app-server` (JSON-RPC over stdio), not `codex exec`:
// - The tool is a dynamic tool (thread/start `dynamicTools`): Codex sends
//   each call to this process (`item/tool/call`, with the call's id) and puts
//   our answer in the conversation as it is. Served over MCP instead (as
//   claude-code.mjs does), the tool came to the model as `bash` in an
//   `mcp__vb` namespace, beside three MCP resource tools (list_mcp_resources,
//   list_mcp_resource_templates, read_mcp_resource) that no setting removes,
//   and Codex put "Wall time: 0.0009 seconds\nOutput:" in front of every result.
// - With `experimentalRawEvents`, Codex reports every item the model gave
//   back (`rawResponseItem/completed`) and the end of every response, with
//   its id and usage (`rawResponse/completed`): one reply each, counted as
//   loop.mjs counts them. `codex exec --json` shows neither, and ends at the
//   first reply with no command, where the loop says so and goes on.
// - A call is answered only once its reply has ended, as loop.mjs runs a
//   reply's commands, one at a time in the reply's order (Codex sends a
//   reply's calls all at once). The run is stopped there, between a reply's
//   last result and the next request: Codex is killed before it has the
//   result, so the next request is never made.
// - Codex logs each request it sends, at trace: ChatGPT is asked over a
//   WebSocket, whose frames the socket library logs (tungstenite::protocol;
//   the handshake and auth targets stay off), and a stand-in over HTTP
//   (codex_http_client::transport). The first request is checked and kept
//   in the log's session record: the tools, the settings and the input it
//   actually sent. Nothing else of that log is kept.
//
// What is switched off. Each run gets a Codex home of its own (CODEX_HOME)
// holding only the config below, a model catalog and a link to the ChatGPT
// login: none of the owner's config,
// instructions, AGENTS.md, skills, rules, memories, plugins or MCP servers.
// Codex's own tools, instructions and context come from two places, and
// both are set here:
// - The model's catalog entry, which Codex fetches from ChatGPT
//   (`codex debug models`, no model call) and is given back changed
//   (`catalogEntry`): no instructions (no `instructions` field is sent at
//   all), tools as plain functions rather than inside Codex's JavaScript
//   `exec` tool (the entry says `tool_mode: "code_mode_only"`), no tool
//   search, no sub-agents, no apply_patch, no clock tools, and the Responses
//   request in the API's own shape (tools in `tools`, parallel calls
//   allowed, as the API's default is) rather than Codex's "lite" one, which
//   sends the tools inside the input and parallel_tool_calls false.
// - The config: shell, exec, view_image, web search, apps, plugins,
//   browser, computer use, image generation, skills, hooks, goals, memories,
//   request_user_input and sub-agents off; no permissions, environment,
//   apps or collaboration-mode messages; approval policy never.

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderError } from '../src/model-apis.js';
import { describe, readLimits } from './codex-account.mjs';
import { budgetClock, budgetLine, budgetWatchdog, resultText, timeSpent } from './loop.mjs';
import { noCommand } from './request.mjs';

const bin = () => process.env.CODEX_BIN || 'codex';

// What Codex and the model's commands inherit is only what a shell needs:
// nothing from the runner's environment (keys, tokens, the owner's CODEX_HOME).
const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'XDG_RUNTIME_DIR'];

/** The environment Codex runs in. */
export function codexEnvironment({ root }, from = process.env) {
  const env = {};
  for (const name of PASSED) if (from[name] != null) env[name] = from[name];
  for (const [name, value] of Object.entries(from)) if (name.startsWith('LC_')) env[name] = value;
  return { ...env, TERM: 'dumb', TMPDIR: join(root, 'tmp'), CODEX_HOME: join(root, 'home') };
}

/** The reason a run that failed isn't an answer, or null if it is one. Errors that end the batch are `fatal`. */
export function codexFailure(read, stderr = '') {
  const said = [read.failed, ...read.errors].filter(Boolean).join(' ');
  if (!said && read.completed) return null;
  const why = said || stderr.trim().split('\n').slice(-3).join(' ') || 'Codex exited without finishing';
  // A message that is a JSON error body: read its message.
  let text = why;
  try {
    text = JSON.parse(why.slice(why.indexOf('{')))?.error?.message ?? why;
  } catch {}
  return {
    message: `Codex: ${text.slice(0, 500)}`,
    limit: /usage limit|rate limit|too many requests|429|quota|try again (in|at|later)/i.test(text),
    fatal: /not supported when using codex|model_not_found|does not exist|unauthori[sz]ed|401|log ?in|authenticat|sandbox|bubblewrap/i.test(text),
  };
}

/** `codex --version`, for the log. */
export function codexVersion() {
  return new Promise((done) => {
    const child = spawn(bin(), ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('error', () => done(null));
    child.on('close', () => done(out.trim().replace(/^codex-cli\s+/, '') || null));
  });
}
// How far past the time budget a run may go (a long last reply, retries)
// before it is taken for stuck.
const GRACE_MINUTES = 30;
const RPC_TIMEOUT_MS = 120_000;
// What Codex logs: warnings, and at trace each request it sends, over HTTP
// or as a WebSocket frame (only the frames: not the handshake, not auth).
const LOG_LEVELS = 'warn,codex_http_client::transport=trace,tungstenite::protocol=trace,tungstenite::protocol::frame=warn';
export const CHATGPT_URL = 'https://chatgpt.com/backend-api/codex/responses';
const CHATGPT_SOCKET = 'wss://chatgpt.com/backend-api/codex/responses';

/** The plan's usage as Codex last reported it, for every run in this process. */
export const plan = { limits: null };

/* What Codex is given ------------------------------------------------------ */

/**
 * The model's catalog entry as Codex fetched it, changed so that Codex adds
 * nothing to the request: no instructions, our tool alone and as itself.
 */
export function catalogEntry(live) {
  const entry = structuredClone(live);
  // Tools as plain functions, not inside Codex's JavaScript `exec` tool.
  delete entry.tool_mode;
  // No team of sub-agents, no apply_patch.
  delete entry.multi_agent_version;
  delete entry.multi_agent_reasoning_effort;
  delete entry.apply_patch_tool_type;
  return {
    ...entry,
    // No clock tools (curr_time, sleep) and no send_user_message_async.
    experimental_supported_tools: [],
    supports_search_tool: false,
    include_skills_usage_instructions: false,
    include_plugin_usage_instructions: false,
    include_apps_usage_instructions: false,
    // No system prompt: with no template, Codex sends no instructions.
    base_instructions: '',
    model_messages: { ...entry.model_messages, instructions_template: null, instructions_variables: null, persistent_instructions: null },
    // The Responses request in the API's shape: tools in `tools`, and
    // parallel calls allowed, the API's default.
    use_responses_lite: false,
    supports_parallel_tool_calls: true,
  };
}

/** What catalogEntry changed, for the log: each key as it was and as it went in (long texts by length). */
export function catalogChanges(live) {
  const changed = catalogEntry(live);
  const shown = (value) => (typeof value === 'string' && value.length > 80 ? `[${value.length} characters]` : (value ?? null));
  const changes = {};
  for (const key of new Set([...Object.keys(live), ...Object.keys(changed)])) {
    if (key === 'model_messages') continue;
    if (JSON.stringify(live[key]) !== JSON.stringify(changed[key])) changes[key] = { was: shown(live[key]), now: key in changed ? shown(changed[key]) : '(removed)' };
  }
  for (const key of ['instructions_template', 'instructions_variables', 'persistent_instructions']) {
    const was = live.model_messages?.[key];
    if (was != null) changes[`model_messages.${key}`] = { was: shown(typeof was === 'string' ? was : JSON.stringify(was)), now: null };
  }
  return changes;
}

const toml = (value) => JSON.stringify(value); // a TOML basic string is a JSON string for everything we write

// Codex's built-in features that would give the model something besides our tool.
export const FEATURES_OFF = [
  'shell_tool', 'unified_exec', 'view_image', 'multi_agent_v2', 'sleep_tool', 'apps', 'plugins', 'remote_plugin',
  'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'computer_use', 'image_generation',
  'in_app_browser', 'in_app_chat', 'skill_search', 'tool_suggest', 'hooks', 'goals', 'memories',
  'code_mode', 'code_mode_only', 'code_mode_host',
];

/** The config.toml for one run. `provider` (a base URL) is for tests against a stand-in for the API. */
export function configFor({ model, effort, catalog, summaries = false, provider = null }) {
  return `# VectorBench standard-harness run through Codex (harness/codex.mjs). Not the owner's Codex config.
${provider ? 'model_provider = "stand-in"\n' : ''}model = ${toml(model)}
model_catalog_json = ${toml(catalog)}
${effort ? `model_reasoning_effort = ${toml(effort)}\n` : ''}model_reasoning_summary = ${toml(summaries ? 'auto' : 'none')}
# The API's default, which the API runs get by sending none.
model_verbosity = "medium"
# No compaction: the conversation is the model's alone, as through the API.
model_auto_compact_token_limit = 1000000000
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
check_for_update_on_startup = false
include_permissions_instructions = false
include_environment_context = false
include_apps_instructions = false
include_collaboration_mode_instructions = false

[history]
persistence = "none"

[skills]
include_instructions = false

[skills.bundled]
enabled = false

[agents]
enabled = false

[tools.experimental_request_user_input]
enabled = false

[features]
${FEATURES_OFF.map((name) => `${name} = false`).join('\n')}
${provider ? `\n[model_providers.stand-in]\nname = "stand-in"\nbase_url = ${toml(provider)}\nwire_api = "responses"\n` : ''}`;
}

/** The thread/start parameters: our tool, raw events, nothing kept on disk. */
export function threadParams({ model, cwd, tool }) {
  return {
    model,
    cwd,
    approvalPolicy: 'never',
    sandbox: 'read-only',
    ephemeral: true,
    experimentalRawEvents: true,
    dynamicTools: [{ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.parameters }],
  };
}

/** The plan's limit as a sentence, if a window of it is used up. */
export function atLimit(limits) {
  const buckets = limits?.rateLimitsByLimitId ?? (limits?.rateLimits ? { codex: limits.rateLimits } : {});
  for (const [id, bucket] of Object.entries(buckets)) {
    if (bucket?.rateLimitReachedType) return `the ChatGPT plan's ${id} limit is reached (${bucket.rateLimitReachedType})`;
    for (const window of [bucket?.primary, bucket?.secondary]) if (window?.usedPercent >= 100) return `the ChatGPT plan's ${id} ${window.windowDurationMins}-minute window is used up`;
  }
  return null;
}

/* Reading what Codex reports --------------------------------------------- */

/** A call's arguments read as strictly as harness/adapters/responses.mjs reads them. */
function readCall(item, tool) {
  const id = item.call_id;
  if (item.type !== 'function_call' || item.name !== tool.name || item.namespace)
    return { id, error: `There is no tool named "${item.namespace ? `${item.namespace}.` : ''}${item.name}", so nothing was run. The only tool is ${tool.name}, which takes {"command": "..."}.` };
  let input;
  try {
    input = JSON.parse(item.arguments);
  } catch {
    return { id, error: `The arguments of that call were not valid JSON, so nothing was run. They began: ${String(item.arguments).slice(0, 200)}` };
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    return { id, error: 'The arguments of that call were not a JSON object, so nothing was run. The tool takes {"command": "..."}.' };
  if (typeof input.command !== 'string') return { id, error: 'That call had no "command" string, so nothing was run. The tool takes {"command": "..."}.' };
  return { id, command: input.command };
}

/** An item that went in to the model (echoed by Codex), not one it gave back. */
const isInput = (item) => ['function_call_output', 'custom_tool_call_output', 'additional_tools'].includes(item?.type) || (item?.type === 'message' && item.role !== 'assistant');

const CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call', 'tool_search_call', 'image_generation_call']);

/** An item for the log: Codex's own bookkeeping and the encrypted reasoning left out. */
function forLog(item) {
  const { internal_chat_message_metadata_passthrough, encrypted_content, ...rest } = item;
  return encrypted_content ? { ...rest, encrypted_content: `[${encrypted_content.length} characters]` } : rest;
}

/** A function_call_output's text and pictures. */
function outputOf(output) {
  if (typeof output === 'string') return { text: output, images: [] };
  const parts = Array.isArray(output) ? output : [];
  return {
    text: parts.filter((part) => part.type === 'input_text').map((part) => part.text).join('\n'),
    images: parts.filter((part) => part.type === 'input_image').map((part) => {
      const [, mime = 'image/png', data = ''] = /^data:([^;]+);base64,(.*)$/s.exec(part.image_url ?? '') ?? [];
      return { mime, data };
    }),
  };
}

/** What Codex's usage counts make of a reply: input includes what the cache held. */
const usageOf = (counts = {}) => ({
  input: counts.inputTokens ?? 0,
  output: counts.outputTokens ?? 0,
  cached: counts.cachedInputTokens ?? 0,
  reasoning: counts.reasoningOutputTokens ?? 0,
});

/** One request Codex logged, as kept: everything but the conversation, which is summarized. */
export function requestRecord(url, body) {
  const { input = [], client_metadata, prompt_cache_key, ...settings } = body;
  return {
    url,
    ...settings,
    input: input.map((item) => ({
      type: item.type ?? 'message',
      ...(item.role && { role: item.role }),
      ...(item.type === 'message' && { text: (Array.isArray(item.content) ? item.content.map((part) => part.text ?? `[${part.type}]`).join('') : String(item.content ?? '')).slice(0, 300) }),
    })),
  };
}

/** A Rust byte-string literal's contents (b"..." as Debug prints it), as bytes. */
function rustBytes(literal) {
  const bytes = [];
  for (let i = 0; i < literal.length; i++) {
    const c = literal[i];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const next = literal[++i];
    if (next === 'x') {
      bytes.push(parseInt(literal.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push({ n: 10, r: 13, t: 9, 0: 0 }[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes);
}

/**
 * A request in Codex's trace log, or null. Over HTTP (a stand-in, or Codex
 * falling back): "... codex_http_client::transport: POST to <url>: <json>".
 * Over the WebSocket ChatGPT is asked on: the frame the socket library
 * logs sending, "... tungstenite::protocol: Sending frame: Frame { ...
 * payload: b"<json>" }", a `response.create` message. A compressed frame
 * can't be read here: { compressed: true }.
 */
export function requestLine(line) {
  let at = line.indexOf('codex_http_client::transport');
  if (at >= 0) {
    const match = /POST to (\S+?): (\{.*)$/s.exec(line.slice(at).replace(/\x1b\[[0-9;]*m/g, ''));
    if (!match || !/\/responses$/.test(match[1])) return null;
    try {
      return { url: match[1], body: JSON.parse(match[2]) };
    } catch {
      return null;
    }
  }
  at = line.indexOf('tungstenite::protocol: Sending frame');
  if (at < 0) return null;
  const frame = line.slice(at);
  if (!frame.includes('opcode: Data(Text)')) return null;
  if (/rsv1: true/.test(frame)) return { compressed: true };
  const payload = /payload: b"(.*)" \}\s*$/s.exec(frame)?.[1];
  if (payload == null) return null;
  try {
    const { type, generate, ...body } = JSON.parse(rustBytes(payload).toString('utf8'));
    // A warm-up message (generate: false) asks for nothing.
    if (type !== 'response.create' || generate === false) return null;
    return { url: CHATGPT_SOCKET, body };
  } catch {
    return null;
  }
}

/* One run ------------------------------------------------------------------ */

/**
 * One run's state, fed Codex's notifications (`handle`), the requests it
 * logged (`request`) and our tool's calls (`call`). It decides when the run
 * is over, the way loop.mjs does, and calls `end()` once when it is;
 * `say(text)` starts a turn with a user message.
 */
export function session({ tool, sandbox, limits, say, end, text = null, clock = Date.now }) {
  const budget = budgetClock({ now: clock });
  let requestedAt = budget.elapsed(); // when the request being answered was sent
  let resumeRetry = null; // set while Codex waits to send a request again
  const replies = [];
  const owners = new Map(); // call id → its reply
  const raw = [];
  const waiters = new Set();
  const sent = { requests: 0, first: null, images: 0, unread: 0 };
  let current = null; // the reply being streamed
  let servedModel = null;
  let misses = 0;
  let looks = 0;
  let submitted = false;
  let exit = null;
  let failure = null;
  let commands = Promise.resolve(); // one command at a time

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
    if (exit || failure || !reply.stopped || !reply.calls.length) return;
    if (reply.uses.some((use) => !reply.results.has(use))) return;
    if (submitted) finish('submitted');
    else overBudget();
  };

  /** Waits until `find()` returns something or the run is over (or `ms` pass, if given). */
  function until(find, ms) {
    const found = find();
    if (found || exit || failure) return Promise.resolve(found);
    return new Promise((done) => {
      let timer = null;
      const waiter = () => {
        const value = find();
        if (!value && !exit && !failure) return;
        waiters.delete(waiter);
        clearTimeout(timer);
        done(value);
      };
      if (ms) {
        timer = setTimeout(() => {
          waiters.delete(waiter);
          done(find());
        }, ms);
      }
      waiters.add(waiter);
    });
  }

  // An item the model gave back, in the reply being streamed (begun by its first item).
  function output(item) {
    if (exit || failure) return;
    if (!current) {
      // Codex asked again after the budget was spent: we were too slow to stop it.
      if (replies.length >= limits.replies) {
        raw.push({ type: 'harness', text: 'stopped a request past the budget' });
        return finish('replies');
      }
      current = { n: replies.length + 1, id: null, items: [], all: [], calls: [], uses: [], results: new Map(), notes: [], counts: null, stopped: false };
      replies.push(current);
    }
    current.items.push(item);
    if (CALLS.has(item.type)) {
      const call = readCall(item, tool);
      current.all.push(call);
      current.uses.push(call.id);
      owners.set(call.id, current);
      poke();
    }
  }

  // An item that went in: a result Codex made itself, or ours as Codex sent it on.
  function input(item) {
    if (item.type !== 'function_call_output' && item.type !== 'custom_tool_call_output') return;
    const reply = owners.get(item.call_id);
    const { text: said, images } = outputOf(item.output);
    if (!reply) return;
    if (reply.results.has(item.call_id)) {
      sent.images += images.length;
      return;
    }
    reply.results.set(item.call_id, { id: item.call_id, by: 'codex', text: said, images });
    poke();
    settle(reply);
  }

  // The response is over: one reply.
  function completed({ responseId, usage }) {
    if (exit || failure) return;
    if (!current) {
      if (replies.length >= limits.replies) return finish('replies');
      current = { n: replies.length + 1, id: null, items: [], all: [], calls: [], uses: [], results: new Map(), notes: [], counts: null, stopped: false };
      replies.push(current);
    }
    const reply = current;
    current = null;
    reply.id = responseId ?? null;
    reply.counts = usage ?? {};
    reply.stopped = true;
    reply.at = new Date(clock()).toISOString();
    const refused = reply.items.some((item) => item.type === 'message' && (item.content ?? []).some((part) => part.type === 'refusal'));
    reply.ended = refused ? 'refused' : reply.all.length ? 'calls' : 'complete';
    reply.calls = reply.ended === 'calls' ? reply.all : [];
    reply.budget = budgetLine(reply.n, 0, limits, budget.elapsed());
    raw.push({ type: 'reply', id: reply.id, usage: reply.counts, output: reply.items.map(forLog) });

    if (refused) return finish('refused');
    if (reply.calls.length) misses = 0;
    else if (++misses >= limits.misses) return finish('no-commands');
    poke();
    settle(reply);
  }

  // The turn is over: Codex waits for the next user message.
  function turnEnded(turn = {}) {
    raw.push({ type: 'turn', id: turn.id ?? null, status: turn.status, error: turn.error ?? null, durationMs: turn.durationMs ?? null });
    if (exit || failure) return;
    if (turn.status === 'failed') {
      const info = turn.error?.codexErrorInfo;
      if (info === 'cyberPolicy' || info === 'misalignmentPolicyViolation') return finish('refused');
      const why = [turn.error?.message, turn.error?.additionalDetails].filter(Boolean).join(' ') || 'the turn failed';
      const read = codexFailure({ failed: why, errors: [], completed: false });
      const error = new ProviderError(read.message, { fatal: read.fatal || ['unauthorized', 'modelNotFound', 'badRequest'].includes(info) });
      error.limit = read.limit || info === 'usageLimitExceeded' || info === 'rateLimitExceeded';
      return fail(error);
    }
    if (turn.status !== 'completed') return fail(new ProviderError(`Codex ended the turn ${turn.status ?? 'without a status'}`));
    const last = replies.at(-1);
    if (current || !last || last.calls.length) return fail(new ProviderError("Codex ended the turn before the reply's results were back"));
    if (overBudget()) return;
    last.said = noCommand;
    say(last.said);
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

    /** One notification from the app-server. */
    handle(message) {
      const params = message.params ?? {};
      switch (message.method) {
        case 'rawResponseItem/completed':
          return isInput(params.item) ? input(params.item) : output(params.item ?? {});
        case 'rawResponse/completed':
          return completed(params);
        case 'turn/completed':
          return turnEnded(params.turn);
        case 'model/rerouted':
          servedModel = params.toModel ?? servedModel;
          (current ?? replies.at(-1))?.notes.push({ role: 'harness', by: 'codex', text: `Codex says the request went to ${params.toModel}, not ${params.fromModel} (${params.reason}).` });
          return raw.push({ type: 'rerouted', ...params });
        case 'thread/compacted':
          (current ?? replies.at(-1))?.notes.push({ role: 'harness', by: 'codex', text: 'Codex compacted the conversation here.' });
          return raw.push({ type: 'compacted' });
        case 'account/rateLimits/updated':
          plan.limits = { rateLimits: params.rateLimits };
          return;
        case 'error':
          // Codex lost the response and will ask again: the lost attempt and the wait don't count.
          if (params.willRetry && !resumeRetry) {
            budget.add('retry', budget.elapsed() - requestedAt);
            resumeRetry = budget.pause('retry');
          }
          return raw.push({ type: message.method, ...params });
        case 'warning':
        case 'configWarning':
        case 'deprecationNotice':
          // Retries and anything else Codex said on its own, for the record.
          return raw.push({ type: message.method, ...params });
        default:
          return;
      }
    },

    /** One request Codex logged sending (`body` null: it was compressed). The first is checked against what we mean to send. */
    request(url, body) {
      sent.requests += 1;
      resumeRetry?.();
      resumeRetry = null;
      requestedAt = budget.elapsed();
      if (!body) sent.unread += 1;
      if (sent.first || !body) return;
      sent.first = requestRecord(url, body);
      raw.unshift({ type: 'request', n: 1, ...sent.first });
      const names = (body.tools ?? []).map((spec) => (spec.type === 'function' ? spec.name : `${spec.type}${spec.name ? ` ${spec.name}` : ''}`));
      const extra = names.filter((name) => name !== tool.name);
      if (extra.length || !names.includes(tool.name)) return fail(new ProviderError(`Codex offered the model ${extra.length ? `tools besides ours: ${extra.join(', ')}` : 'no tool of ours'}`, { fatal: true }));
      if (body.instructions) return fail(new ProviderError(`Codex sent instructions of its own (${body.instructions.length} characters)`, { fatal: true }));
      const added = (body.input ?? []).filter((item) => !(item.role === 'user' && outputOf(item.content).text === text));
      if (text != null && added.length) return fail(new ProviderError(`Codex sent more than our request: ${added.map((item) => item.role ?? item.type).join(', ')}`, { fatal: true }));
    },

    /**
     * One call of our tool, as Codex passed it on. Resolves to the result to
     * send back: { text, images, isError }. Answered once its reply has
     * ended, in the reply's order.
     */
    async call({ id }) {
      const reply = await until(() => {
        const owner = owners.get(id);
        return owner?.stopped ? owner : null;
      });
      if (!reply) return { text: 'Not run: the run is over.', images: [], isError: true };
      const index = reply.uses.indexOf(id);
      await until(() => reply.uses.slice(0, index).every((use) => reply.results.has(use)) || null);

      const job = commands.then(async () => {
        const call = reply.calls.find((c) => c.id === id);
        let result;
        if (submitted) result = { text: 'Not run: the drawing was already submitted.', images: [] };
        else if (exit || failure || !call) result = { text: 'Not run: the run is over.', images: [] };
        else if (call.error) result = { text: `${call.error}\n[${reply.budget}]`, images: [], isError: true };
        else {
          const done = await sandbox.run(call.command);
          looks += done.images.length;
          if (done.submitted) submitted = true;
          result = { text: resultText(done, reply.budget, limits), images: done.images };
        }
        reply.results.set(id, { id, text: result.text, images: result.images });
        poke();
        // May end the run: then Codex is stopped before it has this result.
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

    /** Everything draw() in loop.mjs returns, less the drawing, and what the run had. */
    outcome() {
      const usage = { input: 0, output: 0, cached: 0, reasoning: 0, cost: null };
      const transcript = [];
      for (const reply of replies) {
        const counted = usageOf(reply.counts ?? {});
        for (const key of Object.keys(counted)) usage[key] += counted[key];
        transcript.push({
          role: 'model',
          id: reply.id,
          ended: reply.ended ?? 'truncated',
          text: reply.items
            .filter((item) => item.type === 'message')
            .flatMap((item) => item.content ?? [])
            .filter((part) => part.type === 'output_text')
            .map((part) => part.text)
            .join(''),
          calls: reply.calls,
          usage: counted,
          at: reply.at ?? null,
        });
        if (reply.uses.length) transcript.push({ role: 'results', results: reply.uses.map((use) => reply.results.get(use) ?? { id: use, text: 'Not run: the run ended first.', images: [] }) });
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
        servedModel,
        transcript,
        raw,
        sent,
      };
    },
  };
}

/* The app-server ----------------------------------------------------------- */

/** Runs `codex <args>` with `env` and returns what it printed, or throws. */
function codexOutput(args, env, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin(), args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-4000)));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(out) : reject(new Error(`codex ${args.join(' ')} exited (${code}): ${err.trim().split('\n').filter((line) => !line.startsWith('WARNING')).at(-1) ?? ''}`));
    });
  });
}

/** Lines of a stream, one at a time. */
function lines(stream, each) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      if (line.trim()) each(line);
    }
  });
}

/**
 * Runs one drawing through Codex. Returns what draw() in loop.mjs returns,
 * plus `route` and `session` (what the run had). Throws ProviderError when
 * the run isn't an answer (`limit` set when the plan's usage limit is why).
 */
export async function drawWithCodex({ model, effort, text, tool, sandbox, limits, summaries = false, provider = null }) {
  const auth = join(process.env.CODEX_AUTH_HOME || join(homedir(), '.codex'), 'auth.json');
  try {
    if (JSON.parse(await readFile(auth, 'utf8')).auth_mode !== 'chatgpt') throw new Error('not a ChatGPT login');
  } catch (error) {
    throw new ProviderError(`Codex isn't logged in with ChatGPT (${auth}: ${error.message}); run \`codex login\``, { fatal: true });
  }

  // The plan's usage first: a run started at the limit fails on its first request. (A stand-in doesn't use it.)
  let usageBefore = null;
  try {
    if (!provider) usageBefore = await readLimits();
    plan.limits = usageBefore ?? plan.limits;
  } catch {}
  const limited = provider ? null : atLimit(plan.limits);
  if (limited) {
    const error = new ProviderError(`${limited}\n${describe(plan.limits)}`);
    error.limit = true;
    throw error;
  }

  const root = await mkdtemp(join(tmpdir(), 'vb-codex-std-'));
  const work = join(root, 'work');
  const home = join(root, 'home');
  await Promise.all([mkdir(work), mkdir(join(root, 'tmp')), mkdir(home)]);
  await symlink(auth, join(home, 'auth.json'));
  const env = { ...codexEnvironment({ root }), NO_COLOR: '1' };

  let child = null;
  let stopping = false;
  const stop = () => {
    if (stopping || !child) return;
    stopping = true;
    child.kill('SIGTERM');
    setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), 5000).unref();
  };

  try {
    // The model's catalog entry as ChatGPT gives it to this Codex (no model call), changed.
    await writeFile(join(home, 'config.toml'), 'check_for_update_on_startup = false\n');
    const version = await codexVersion();
    let live;
    try {
      live = JSON.parse(await codexOutput(['debug', 'models'], env)).models?.find((entry) => entry.slug === model);
    } catch (error) {
      throw new ProviderError(`couldn't read Codex's model catalog: ${error.message}`, { fatal: true });
    }
    if (!live) throw new ProviderError(`Codex ${version ?? ''} has no ${model} in its model catalog on this plan; a newer Codex may (CODEX_BIN)`, { fatal: true });
    const catalog = join(home, 'catalog.json');
    await writeFile(catalog, JSON.stringify({ models: [catalogEntry(live)] }, null, 1));
    await writeFile(join(home, 'config.toml'), configFor({ model, effort, catalog, summaries, provider }));

    let nextId = 1;
    const pending = new Map();
    const send = (message) => child?.stdin.writable && child.stdin.write(JSON.stringify(message) + '\n');
    const rpc = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new ProviderError(`Codex didn't answer ${method} within ${RPC_TIMEOUT_MS / 1000} s`));
        }, RPC_TIMEOUT_MS);
        pending.set(id, (message) => {
          clearTimeout(timer);
          message.error ? reject(new ProviderError(`Codex ${method}: ${message.error.message}`, { fatal: /auth|log ?in|model/i.test(message.error.message ?? '') })) : resolve(message.result);
        });
        send({ method, id, params });
      });

    let threadId = null;
    const say = (said) =>
      rpc('turn/start', { threadId, input: [{ type: 'text', text: said, text_elements: [] }] }).catch((error) => run.fail(error));
    const run = session({ tool, sandbox, limits, say, end: stop, text });
    const cancelWatchdog = budgetWatchdog(run.budget, (limits.minutes + GRACE_MINUTES) * 60000, () => run.fail(new ProviderError(`Codex was still going ${GRACE_MINUTES} minutes past the time budget`)));

    let stderr = '';
    const closed = new Promise((done) => {
      try {
        child = spawn(bin(), ['app-server'], { cwd: work, env: { ...env, RUST_LOG: LOG_LEVELS }, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) {
        run.fail(new ProviderError(`couldn't start codex: ${error.message}`, { fatal: true }));
        return done({});
      }
      child.stdin.on('error', () => {});
      child.on('error', (error) => run.fail(new ProviderError(`couldn't start codex: ${error.message}`, { fatal: true })));
      child.on('close', (code, signal) => done({ code, signal }));
      lines(child.stderr, (line) => {
        const logged = requestLine(line);
        if (logged) {
          try {
            logged.compressed ? run.request(null, null) : run.request(logged.url, logged.body);
          } catch (error) {
            run.fail(error);
          }
          return;
        }
        // Nothing of the transports' own log is kept.
        if (!line.includes('codex_http_client') && !line.includes('tungstenite')) stderr = (stderr + line.replace(/\x1b\[[0-9;]*m/g, '').replace(/Bearer \S+/g, 'Bearer [hidden]') + '\n').slice(-20_000);
      });
      lines(child.stdout, (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (message.id !== undefined && !message.method) {
          pending.get(message.id)?.(message);
          pending.delete(message.id);
        } else if (message.method === 'item/tool/call' && message.id !== undefined) {
          run.call({ id: message.params?.callId }).then((result) =>
            send({
              id: message.id,
              result: {
                contentItems: [
                  { type: 'inputText', text: result.text },
                  ...(result.images ?? []).map((image) => ({ type: 'inputImage', imageUrl: `data:${image.mime};base64,${image.data}` })),
                ],
                success: !result.isError,
              },
            }),
          );
        } else if (message.id !== undefined && message.method) {
          // Approvals, questions for a person and anything else: there is no one to ask.
          send({ id: message.id, error: { code: -32601, message: `${message.method} is not available in this run` } });
        } else {
          try {
            run.handle(message);
          } catch (error) {
            run.fail(error);
          }
        }
      });
    });

    try {
      await rpc('initialize', { clientInfo: { name: 'vectorbench_harness', title: 'VectorBench standard harness', version: '1.0.0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
      send({ method: 'initialized', params: {} });
      const started = await rpc('thread/start', threadParams({ model, cwd: work, tool }));
      threadId = started?.thread?.id;
      if (!threadId) throw new ProviderError('Codex started no thread');
      await rpc('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
    } catch (error) {
      run.fail(error instanceof ProviderError ? error : new ProviderError(error.message));
    }
    const ended = await closed;
    cancelWatchdog();
    run.budget.stop();

    // Everything the run made, whether or not it is an answer.
    const made = async () => {
      const { sent, ...result } = run.outcome();
      return {
        ...result,
        svg: await sandbox.read('drawing.svg'),
        route: { via: 'codex', style: 'codex', url: sent.first?.url ?? CHATGPT_URL },
        session: {
          codex: version,
          catalog: catalogChanges(live),
          requests: sent.requests,
          ...(sent.unread && { requestsUnread: sent.unread }),
          firstRequest: sent.first,
          imagesSentBack: sent.images,
          planBefore: usageBefore ? describe(usageBefore) : null,
          planAfter: plan.limits ? describe(plan.limits) : null,
        },
      };
    };

    let failure = run.failure;
    if (!failure && !run.exit) {
      const why = stderr.trim().split('\n').slice(-3).join(' ') || `it exited (${ended.signal ?? ended.code}) before the run was over`;
      failure = new ProviderError(`Codex: ${why}`, { fatal: /authenticat|log ?in|not logged/i.test(why) });
    }
    if (failure) {
      // Not an answer, but what it got to is kept for a look (scripts/harness.mjs saves it beside no log).
      failure.partial = await made().catch(() => null);
      throw failure;
    }
    return await made();
  } finally {
    stop();
    await rm(root, { recursive: true, force: true });
  }
}
