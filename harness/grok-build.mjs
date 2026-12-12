// The xAI models with tools on a Grok plan: Grok Build's headless mode asks
// the model, and the one tool that runs anything is ours, served from this
// process over MCP, so the model gets the same request, the same tool, the
// same sandbox and the same budget as harness/loop.mjs gives it through the
// API. The model of this file is harness/claude-code.mjs: Grok Build writes
// the same stream of events, so the run's state is that file's `session`.
//
// What the model has (Grok Build 1.0.100, 4 December 2026): three tools.
// `vb__bash` is ours, with our description and schema. `search_tool` and
// `use_tool` are Grok Build's way to MCP tools and can't be switched off:
// the model usually looks our tool up with the first and calls it through
// the second ({"tool_name": "vb__bash", "tool_input": {...}}), which reaches
// us as the same call. A reply spent on `search_tool` counts against the
// budget of replies like any other, so a run here may have one or two fewer
// for drawing than the same run through the API. Every built-in that reads,
// writes or runs anything on this machine, the web and X search, sub-agents,
// plans, memory and skills are off; the first event of each run lists the
// tools the session had, and the run fails if there is one more.
//
// What Grok Build sends that our loop does not: a short system prompt of its
// own (about 1,300 input tokens with the tools; an agent file with an empty
// body is as bare as it goes), the working directory (an empty temp folder)
// and the date. No output cap is ours to set. Pictures reach the model as
// pictures (`expose_image_base64 = false`): in the probe it described the
// stripes `view` showed it.
//
// That working directory is a folder on this machine, not /work, and the
// model may take it at its word: Grok 4.7's chess-knight (5 December 2026)
// was saved to /tmp/vb-grok-…/work/drawing.svg in the sandbox, and lost. So
// the same path leads to /work inside the sandbox before the run starts.
//
// Grok Build runs a call before it has written the end of the reply that
// made it, so a call is matched to its reply (by its command: the MCP call
// carries no id) as soon as the block is whole.
//
// Headless mode takes one prompt and reads nothing after it, so the loop's
// "That reply ran no command" message is sent by resuming the session in a
// new process.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderError } from '../src/model-apis.js';
import { answerRpc, serve, session } from './claude-code.mjs';
import { budgetWatchdog } from './loop.mjs';

const SERVER = 'vb';
const GRACE_MINUTES = 30;

/** The name the model calls our tool by, directly or inside `use_tool`. */
export const toolName = (tool) => `${SERVER}__${tool.name}`;

// Every tool Grok Build has of its own that a flag can take away. A name it
// doesn't know only earns a warning, and one that is missing here stops the
// run at its first event, so the list errs long.
export const BUILT_INS = [
  'run_terminal_command', 'read_file', 'search_replace', 'list_dir', 'grep', 'write', 'kill_command_or_subagent',
  'get_command_or_subagent_output', 'wait_commands_or_subagents', 'monitor', 'workflow', 'todo_write',
  'scheduler_create', 'scheduler_delete', 'scheduler_list', 'enter_plan_mode', 'exit_plan_mode', 'ask_user_question',
  'send_feedback', 'image_gen', 'image_edit', 'image_to_video', 'reference_to_video', 'Agent', 'x_search',
];

/** What harness/claude-code.mjs's session needs to know about Grok Build. */
export const GROK_BUILD = {
  by: 'grok-build',
  name: 'Grok Build',
  allowed: (tool) => ['search_tool', 'use_tool', toolName(tool)],
  // The first event comes before the MCP server has answered: it may not list our tool yet.
  listsOurTool: false,
  onPlan: (source) => source === 'oauth',
  // Seen on 1.0.100: the tool is called once its block is whole, and the reply's end is written after the result.
  eager: true,
  unwrap(block, input, tool) {
    if (block.name === toolName(tool)) return input;
    if (block.name !== 'use_tool' || ![toolName(tool), tool.name].includes(input?.tool_name)) return null;
    let args = input.tool_input;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {}
    }
    return args ?? {};
  },
};

/** Where the plan's sign-in is kept. Used in place, never copied: Grok Build refreshes it. */
export const authPath = (from = process.env) => from.GROK_AUTH_PATH || join(from.GROK_HOME || join(homedir(), '.grok'), 'auth.json');

/** Grok Build's own settings for one run, as config.toml in a home of its own. */
export const config = ({ mcpUrl, limits }) =>
  [
    '[cli]',
    'auto_update = false',
    '',
    `[mcp_servers.${SERVER}]`,
    `url = ${JSON.stringify(mcpUrl)}`,
    // Long enough for a command that runs to its limit, and the collection after it.
    `tool_timeout_sec = ${limits.commandSeconds + 120}`,
    // Pictures go to the model as pictures, not as base64 text.
    'expose_image_base64 = false',
    '',
  ].join('\n');

/** An agent with no instructions of ours and none of Grok Build's skills. */
export const AGENT = ['---', 'name: vb', 'description: One tool, served over MCP.', 'promptMode: full', 'discoverSkills: false', 'inheritSkills: false', '---', ''].join('\n');

/** The environment Grok Build runs in: ours, less anything that would change who pays or what it sends. */
export function environment({ home }, from = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(from)) {
    if (/^(XAI_|GROK_)/.test(name)) continue;
    env[name] = value;
  }
  return {
    ...env,
    // A home of its own: no settings, sessions, skills or MCP servers of the user's (Grok Build also reads ~/.claude).
    HOME: home,
    GROK_HOME: home,
    GROK_AUTH_PATH: authPath(from),
    GROK_MEMORY: '0',
    GROK_DISABLE_AUTOUPDATER: '1',
    // Every image `view` made reaches the model, however many one command makes.
    GROK_MAX_MCP_OUTPUT_BYTES: '50000000',
  };
}

/** Grok Build's flags: as bare as it allows. `resume` goes on with the session instead of starting it. */
export function flags({ model, effort, limits, agentFile, promptFile, cwd, sessionId, resume = false }) {
  return [
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
    '--prompt-file', promptFile, '--verbatim',
    '-m', model, ...(effort ? ['--reasoning-effort', effort] : []),
    '--agent', agentFile, '--disallowed-tools', BUILT_INS.join(','),
    '--always-approve', '--no-subagents', '--no-plan', '--no-memory', '--disable-web-search',
    // A backstop only: the run is stopped by its own count of replies first.
    '--max-turns', String(limits.replies + 1),
    '--output-format', 'streaming-messages-json', '--include-partial-messages',
    '--cwd', cwd,
  ];
}

/**
 * Runs one drawing through Grok Build. Returns what draw() in loop.mjs
 * returns, plus `route`. Throws ProviderError when the run isn't an answer.
 */
export async function drawWithGrokBuild({ model, effort, text, tool, sandbox, limits }) {
  const bin = process.env.GROK_BIN || 'grok';
  const home = await mkdtemp(join(tmpdir(), 'vb-grok-'));
  // An empty folder of its own: Grok Build tells the model its working directory.
  const cwd = join(home, 'work');
  await mkdir(cwd);
  const agentFile = join(home, 'vb-agent.md');
  await writeFile(agentFile, AGENT);
  const sessionId = randomUUID();

  let child = null;
  let next = null; // what to say when the process that heard the last turn has gone
  let stopping = false;
  const stop = () => {
    stopping = true;
    if (!child) return;
    const ending = child;
    ending.kill('SIGTERM');
    setTimeout(() => ending.exitCode === null && ending.signalCode === null && ending.kill('SIGKILL'), 5000).unref();
  };

  // Whatever the model saves in the folder Grok Build names lands in /work.
  try {
    await sandbox.alias(cwd);
  } catch (error) {
    await rm(home, { recursive: true, force: true });
    throw error;
  }
  const run = session({ tool, sandbox, limits, say: (said) => (next = said), end: stop, agent: GROK_BUILD });
  const server = await serve((message) => answerRpc(message, { tool, call: run.call }));
  await writeFile(join(home, 'config.toml'), config({ mcpUrl: server.url, limits }));
  const cancelWatchdog = budgetWatchdog(run.budget, (limits.minutes + GRACE_MINUTES) * 60000, () => run.fail(new ProviderError(`Grok Build was still going ${GRACE_MINUTES} minutes past the time budget`)));

  let stderr = '';
  let turn = 0;
  /** One process: one user message and everything the model does until it stops calling tools. */
  const ask = async (said, resume) => {
    const promptFile = join(home, `prompt-${++turn}.txt`);
    await writeFile(promptFile, said);
    return new Promise((done) => {
      try {
        child = spawn(bin, flags({ model, effort, limits, agentFile, promptFile, cwd, sessionId, resume }), { cwd, env: environment({ home }), stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        run.fail(new ProviderError(`couldn't start grok: ${error.message}`, { fatal: true }));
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
      child.on('error', (error) => run.fail(new ProviderError(`couldn't start grok: ${error.message}`, { fatal: true })));
      child.on('close', (code, signal) => done({ code, signal }));
    });
  };

  let closed;
  try {
    closed = await ask(text, false);
    while (next && !stopping && !run.exit && !run.failure) {
      const said = next;
      next = null;
      closed = await ask(said, true);
    }
  } finally {
    cancelWatchdog();
    run.budget.stop();
    await server.close();
    await rm(home, { recursive: true, force: true });
  }

  if (run.failure) throw run.failure;
  if (!run.exit) {
    const why = stderr.trim().split('\n').slice(-3).join(' ') || `it exited (${closed.signal ?? closed.code}) before the run was over`;
    throw new ProviderError(`Grok Build: ${why}`, { fatal: /authenticat|log ?in|signed in|sign in|usage limit|rate limit/i.test(why) });
  }

  const svg = await sandbox.read('drawing.svg');
  const { init, ...result } = run.outcome();
  return { ...result, svg, route: { via: 'grok-build', style: 'grok-build', url: 'https://cli-chat-proxy.grok.com/v1' } };
}
