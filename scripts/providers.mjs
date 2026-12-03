// One adapter per API that `npm run generate` can ask for a drawing, with
// our own keys and each provider's own address (or, for a model listed in
// ROUTES at the end, a cheaper address that takes the same request). The requests and the reading
// of the answers are in src/model-apis.js; each adapter here reports back in
// that file's shape:
//
//   { text, ended: 'complete' | 'refused' | 'truncated', id, servedModel, usage }
//
// A thrown ProviderError means the request itself failed (network, rate
// limit, bad key): no answer was given, so it can be asked again.

import Anthropic from '@anthropic-ai/sdk';
import { tmpdir } from 'node:os';
import { ProviderError, RETRIES, authHeaders, presets, styles, timing } from '../src/model-apis.js';

export { ProviderError, timing };

/* Anthropic ---------------------------------------------------------------- */

let anthropicClient;

const anthropic = {
  key: 'ANTHROPIC_API_KEY',
  ready: () => Boolean(process.env.ANTHROPIC_API_KEY),

  async generate({ model, text, maxOutputTokens, effort }) {
    // Always Anthropic's own API, whatever ANTHROPIC_BASE_URL says: the
    // drawings are published as coming from the provider directly.
    anthropicClient ??= new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      baseURL: 'https://api.anthropic.com',
      maxRetries: RETRIES,
    });

    let message;
    try {
      // Streamed so a long answer can't hit an HTTP timeout. Thinking is
      // always on for these models; effort sets how much. No `fallbacks`: if
      // this model declines, another model's drawing must not take its place.
      message = await anthropicClient.messages
        .stream({
          model,
          max_tokens: maxOutputTokens,
          ...(effort && { output_config: { effort } }),
          messages: [{ role: 'user', content: text }],
        })
        .finalMessage();
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) throw new ProviderError('Anthropic rejected ANTHROPIC_API_KEY', { fatal: true });
      if (error instanceof Anthropic.PermissionDeniedError) throw new ProviderError(`Anthropic refused access: ${error.message}`, { fatal: true });
      if (error instanceof Anthropic.NotFoundError) throw new ProviderError(`Anthropic has no model "${model}"`);
      if (error instanceof Anthropic.RateLimitError) throw new ProviderError('Anthropic is still rate limiting after several waits');
      if (error instanceof Anthropic.APIConnectionError) throw new ProviderError("couldn't reach api.anthropic.com");
      if (error instanceof Anthropic.APIError) throw new ProviderError(`Anthropic answered ${error.status}: ${error.message}`);
      throw error;
    }

    return {
      text: message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
      ended: message.stop_reason === 'end_turn' ? 'complete' : message.stop_reason === 'refusal' ? 'refused' : 'truncated',
      id: message.id,
      servedModel: message.model,
      usage: { input: message.usage.input_tokens, output: message.usage.output_tokens },
    };
  },
};

/* Anthropic through a Claude subscription ------------------------------- */

// The same Anthropic models, asked through Claude Code's headless mode on the
// owner's Claude subscription instead of paid API credits. As close to the
// bare Messages call as the CLI allows: an empty system prompt, no tools, no
// settings, hooks or MCP servers, one turn. Needs `claude auth login` (or
// CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`); any API key or base URL
// in the environment is removed so the subscription is what pays.
const claudeCode = {
  key: 'a Claude subscription login (claude auth login)',
  ready: () => true,

  // The last weekly plan use the CLI reported (0..1). Past the ceiling, stop
  // asking so the owner's other sessions keep room; skipped prompts are asked
  // again on the next run.
  weeklyUse: 0,
  ceiling: Number(process.env.CLAUDE_USAGE_CEILING ?? 0.9),

  async generate({ model, text, maxOutputTokens, effort }) {
    if (claudeCode.weeklyUse >= claudeCode.ceiling)
      throw new ProviderError(`the Claude plan is at ${Math.round(claudeCode.weeklyUse * 100)}% of its weekly limit (ceiling ${Math.round(claudeCode.ceiling * 100)}%)`);
    const { spawn } = await import('node:child_process');
    const env = { ...process.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens) };
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete env[name];
    const args = [
      '-p', '--model', model, ...(effort ? ['--effort', effort] : []),
      '--system-prompt', '', '--tools', '', '--setting-sources', '', '--strict-mcp-config',
      '--no-session-persistence', '--max-turns', '1', '--output-format', 'stream-json', '--verbose',
    ];

    const lines = await new Promise((done, failed) => {
      const child = spawn('claude', args, { env, cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.on('error', (error) => failed(new ProviderError(`couldn't start claude: ${error.message}`, { fatal: true })));
      child.on('close', () => done({ out, err }));
      child.stdin.end(text);
    });

    const events = lines.out.split('\n').filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    const result = events.findLast((event) => event.type === 'result');
    const init = events.find((event) => event.type === 'system' && event.subtype === 'init');
    const weekly = events.findLast((event) => event.type === 'rate_limit_event')?.rate_limit_info?.unifiedWindows?.seven_day;
    if (weekly?.utilization != null) claudeCode.weeklyUse = weekly.utilization;
    const messages = events.filter((event) => event.type === 'assistant').map((event) => event.message);
    const last = messages.at(-1);
    // Running out of output room is an answer that was cut off, not a failed request.
    if (result?.is_error && /output token maximum/i.test(result.result ?? ''))
      return { text: '', ended: 'truncated', id: last?.id ?? null, servedModel: last?.model ?? model, usage: { input: null, output: null, via: 'claude-code subscription' } };
    if (!result || result.is_error || !last) {
      const why = result?.result || lines.err.trim() || 'no answer';
      throw new ProviderError(`Claude Code: ${why}`, { fatal: /authenticate|log ?in|time limit/i.test(why) });
    }
    if (init?.apiKeySource && init.apiKeySource !== 'none')
      throw new ProviderError(`Claude Code used an API key (${init.apiKeySource}), not the subscription`, { fatal: true });

    // Claude Code continues a turn that hits the output cap in further requests.
    // A single API answer can't do that, so more than the cap counts as cut off.
    const overCap = (result.usage?.output_tokens ?? 0) > maxOutputTokens;
    const stop = overCap ? 'max_tokens' : (result.stop_reason ?? last.stop_reason);
    return {
      text: messages.flatMap((message) => message.content).filter((block) => block.type === 'text').map((block) => block.text).join(''),
      ended: stop === 'end_turn' ? 'complete' : stop === 'refusal' ? 'refused' : 'truncated',
      id: last.id,
      servedModel: last.model,
      usage: { input: result.usage?.input_tokens ?? null, output: result.usage?.output_tokens ?? null, via: 'claude-code subscription' },
    };
  },
};

/* Everything else: src/model-apis.js with our key and the provider's address -- */

// `route` moves the same request to another address: only the URL and the
// key change, never the body (see ROUTES below).
function over(key, id, route = {}) {
  const { style, url: official, auth, ...options } = presets.find((preset) => preset.id === id);
  const url = route.url ?? official;
  return {
    key,
    url,
    ready: () => Boolean(process.env[key]),
    // One plain request, as these runs have always been made. A preset's
    // `stream` is for browsers, which can't hold a request open as long.
    // The exception is a Responses API with no background mode (xAI), which
    // closes a plain request that thinks for long; that one streams here too.
    generate: (ask) =>
      styles[style]({ ...options, ...ask, stream: style === 'responses' && Boolean(options.stream), url, headers: authHeaders(auth, process.env[key], style) }),
  };
}

// Where each adapter's requests go, for the drawing's log. Claude Code talks
// to Anthropic's own API too: any other base URL is removed from its environment.
anthropic.url = 'https://api.anthropic.com/v1/messages';
claudeCode.url = 'https://api.anthropic.com/v1/messages';

export const providers = {
  anthropic,
  'claude-code': claudeCode,
  openai: over('OPENAI_API_KEY', 'openai'),
  xai: over('XAI_API_KEY', 'xai'),
  gemini: over('GEMINI_API_KEY', 'gemini'),
  // For labs with no API of their own that we can use directly.
  openrouter: over('OPENROUTER_API_KEY', 'openrouter'),
  // OpenRouter again, held to the maker's own endpoint (see the presets).
  'openrouter-moonshot': over('OPENROUTER_API_KEY', 'openrouter-moonshot'),
  'openrouter-alibaba': over('OPENROUTER_API_KEY', 'openrouter-alibaba'),
};

/* Routes -------------------------------------------------------------------- */

// A cheaper address for one model's requests on our own runs, by the model's
// id in bench.config.mjs:
//
//   'some-model': { via: 'gateway-name', url: 'https://…/v1/responses', key: 'GATEWAY_API_KEY', model: 'id-the-gateway-expects' }
//
// A route may change the URL, the key and (`model`, optional) the id string
// the gateway knows the model by. The request body is the one the model's
// own adapter sends, which test/vacuum.test.mjs holds every route to. A
// model with no entry is asked at its maker's address, as before.
//
// A route only belongs here once a probe shows it is genuine: the same model
// answers, at the effort and output cap we send, with nothing added to the
// request. None passed on 16 Nov 2026, so the map is empty:
//
//   OpenRouter, for the OpenAI, Google and xAI models: list price, the same
//     as going direct, and a different request body.
//   OpenRouter, meta/muse-spark-1.3-contributor (about 20x cheaper): a
//     separately listed tier that trains on prompts, not the model we name.
//
// Kimi K3.1 Pro and Qwen4 Max (added 16 Nov 2026) need no route: OpenRouter
// is their adapter, at the makers' list prices, and probes showed the maker
// serving each one (provider "Moonshot AI" and "Alibaba") at the effort sent,
// with reasoning tokens reported and nothing added to the prompt (Kimi's own
// chat template counts 88 tokens for "Say hi." on every host). Both are
// pinned to the maker's endpoint. Looked at and not used:
//
//   OpenRouter's other Kimi K3.1 Pro hosts (Relace, Wafer and others, down
//     to $0.24 in and $8.40 out against Moonshot's $2 and $10): fp4 or mxfp4
//     copies of the open weights run by third parties. The request is pinned
//     to Moonshot's own endpoint instead.
//   Together and Alibaba Model Studio, Kimi K3.1 Pro: list price or above,
//     and not the maker.
//   Alibaba Model Studio direct, Qwen4 Max (DASHSCOPE_API_KEY): genuine and
//     the same price as OpenRouter's Alibaba endpoint, but a second request
//     shape (`reasoning_effort`) for no saving.
//   OpenRouter's Novita endpoint for Qwen4 Max (6% under list): appeared
//     during the first run and served one unpinned request. Not the maker,
//     so that answer was set aside and the prompt asked again of Alibaba.
export const ROUTES = {};

/**
 * How one model from bench.config.mjs is asked on our own runs: its route if
 * it has one, else `adapter` (the model's own, or 'claude-code' in its place).
 * `via` and `url` go in the drawing's log; `model` is the id string sent.
 */
export function routeFor(model, adapter = model.via) {
  const route = adapter === model.via ? ROUTES[model.id] : undefined;
  if (route && !presets.some((preset) => preset.id === model.via)) throw new Error(`${model.id} can't be routed: "${model.via}" has no request style in src/model-apis.js`);
  if (route && model.via === 'anthropic') throw new Error(`${model.id} can't be routed: Anthropic models are asked directly`);
  const provider = route ? over(route.key, model.via, route) : providers[adapter];
  const sent = route?.model ?? model.model;
  return {
    via: route?.via ?? adapter,
    url: provider.url,
    key: provider.key,
    model: sent,
    ready: provider.ready,
    generate: (ask) => provider.generate({ ...ask, model: sent }),
  };
}
