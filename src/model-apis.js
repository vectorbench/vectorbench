// How to ask a model for a drawing over each kind of API, and how to read
// the answer. One user message at a given reasoning effort and nothing else
// (no system prompt, no temperature, no tools), answered in one shape:
//
//   { text, ended: 'complete' | 'refused' | 'truncated', id, servedModel, usage }
//
// Used by `npm run generate` (scripts/providers.mjs, with our keys) and by
// the tool-using harness (harness/adapters/). Nothing here knows where the
// key came from.
//
// A thrown ProviderError means the request itself failed (network, rate
// limit, bad key): no answer was given, so it can be asked again.

export class ProviderError extends Error {
  /**
   * `fatal`: nothing sent to this provider will work until something is fixed (key, credit).
   * `cancelled`: the person asking gave up; nothing went wrong.
   */
  constructor(message, { fatal = false, cancelled = false } = {}) {
    super(message);
    this.fatal = fatal;
    this.cancelled = cancelled;
  }
}

export const RETRIES = 4;

// At maximum effort one drawing can take half an hour, longer than any HTTP
// request should stay open. Background requests are asked how they're
// getting on every `timing.pollMs`.
export const timing = { pollMs: 10_000, giveUpMs: 90 * 60 * 1000, requestMs: 5 * 60 * 1000 };

const cancelled = () => new ProviderError('Cancelled.', { cancelled: true });

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const stop = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Polls `get()` until `running(data)` is false; returns the last answer. */
async function waitFor(get, running, what, { signal, onStatus } = {}) {
  const started = Date.now();
  for (;;) {
    const data = await get();
    if (!running(data)) return data;
    onStatus?.(String(data.status ?? 'in_progress'));
    if (Date.now() - started > timing.giveUpMs) throw new ProviderError(`${what} was still running after ${timing.giveUpMs / 60000} minutes`);
    await sleep(timing.pollMs, signal);
  }
}

/**
 * Sends JSON, waiting out rate limits and server errors, and returns the
 * successful Response. `declined(status, body)` lets a caller say that an
 * error response is the model's answer (a safety block) rather than a failed
 * request; that comes back as `{ declined }`.
 *
 * `timeoutMs: 0` is for streamed answers, which stay open as long as the
 * model is writing.
 */
async function request(method, url, headers, body, { declined = () => false, signal, retries = RETRIES, timeoutMs = timing.requestMs } = {}) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      const limits = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
      response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: limits.length > 1 ? AbortSignal.any(limits) : limits[0],
      });
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      if (attempt < retries) {
        await sleep(2000 * 2 ** attempt, signal);
        continue;
      }
      throw new ProviderError(`couldn't reach ${new URL(url).host} (${error.cause?.code ?? error.name})`);
    }
    if (response.ok) return { response };

    const raw = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {}
    // Providers disagree on the envelope: {error: {...}}, [{error: {...}}],
    // or {code, error: "message"}.
    const envelope = Array.isArray(parsed) ? parsed[0] : parsed;
    const problem = typeof envelope?.error === 'object' ? envelope.error : envelope;
    if (declined(response.status, problem)) return { declined: problem };

    const detail = raw.slice(0, 300).replace(/\s+/g, ' ');
    // Out of credit or over a hard quota is a 429 that waiting won't fix.
    const code = String(problem?.code);
    const exhausted = code !== 'rate_limit_exceeded' && /credit_balance_exhausted|insufficient_quota|quota_exceeded|_limit_exceeded$/.test(code);
    // Some providers answer a bad key with a 400 rather than a 401.
    const badKey = response.status < 500 && /api key|authentication/i.test(detail);
    const retryable = !exhausted && !badKey && (response.status === 408 || response.status === 429 || response.status >= 500);
    if (retryable && attempt < retries) {
      const wait = Number(response.headers.get('retry-after')) * 1000 || 2000 * 2 ** attempt;
      await sleep(Math.min(wait, 60_000), signal);
      continue;
    }
    const fatal = exhausted || badKey || [401, 402, 403].includes(response.status);
    throw new ProviderError(`${new URL(url).host} answered ${response.status}: ${detail}`, { fatal });
  }
}

async function sendJson(method, url, headers, body, options) {
  const result = await request(method, url, headers, body, options);
  return result.declined ? { declined: result.declined } : result.response.json();
}

/** The JSON objects of a server-sent event stream, in order. */
async function* events(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = done ? '' : blocks.pop();
    for (const block of blocks) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data || data === '[DONE]') continue;
      try {
        yield JSON.parse(data);
      } catch {}
    }
    if (done) return;
  }
}

/** Reads a stream to its end, turning a dropped connection into a ProviderError. */
async function eachEvent(response, url, signal, handle) {
  try {
    for await (const event of events(response)) handle(event);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal?.aborted) throw cancelled();
    throw new ProviderError(`the connection to ${new URL(url).host} dropped before the answer finished (${error.name})`);
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** `extra` laid over `body`; objects are merged, anything else replaces. */
function merge(body, extra) {
  if (!isObject(extra)) return body;
  const out = { ...body };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = isObject(value) && isObject(out[key]) ? merge(out[key], value) : value;
  }
  return out;
}

/** Where a background request is asked about: `{id}` in the template, or the id appended. */
function statusAt(template, id) {
  return template.includes('{id}') ? template.replace('{id}', encodeURIComponent(id)) : `${template.replace(/\/+$/, '')}/${id}`;
}

/**
 * Waits for a background request, then deletes the provider's stored copy.
 * If the person asking gives up, the provider is told to stop too.
 */
async function background(first, { at, headers, running, what, signal, onStatus, retries, declined }) {
  let data = first;
  try {
    if (running(data)) data = await waitFor(() => sendJson('GET', at, headers, undefined, { signal, retries, declined }), running, what, { signal, onStatus });
  } catch (error) {
    if (error.cancelled) sendJson('POST', `${at}/cancel`, headers, undefined, { retries: 0 }).catch(() => {});
    throw error;
  }
  await sendJson('DELETE', at, headers, undefined, { retries, declined }).catch(() => {});
  return data;
}

// The plumbing above, for the tool-using harness (harness/adapters/), whose
// requests have more than one turn but fail, stream and wait the same way.
export { request, sendJson, eachEvent, background, merge, statusAt };

/* Request bodies ------------------------------------------------------------ */

// Kept apart from the calls so the exact request can be shown before it is
// sent. A missing effort or token limit is left out, and the API's own
// default applies.
const bodies = {
  responses: ({ model, text, maxOutputTokens, effort, asMessages = false, background: inBackground = false, stream = false, extraBody }) =>
    merge(
      {
        model,
        input: asMessages ? [{ role: 'user', content: text }] : text,
        ...(maxOutputTokens && { max_output_tokens: maxOutputTokens }),
        ...(effort && { reasoning: { effort } }),
        // A background response has to be stored while it runs; it's
        // deleted once we have it.
        ...(inBackground ? { background: true, store: true } : { store: false }),
        // Streamed where the API has no background mode, so a long think
        // can't outlast the connection.
        ...(stream && !inBackground && { stream: true }),
      },
      extraBody,
    ),

  interactions: ({ model, text, maxOutputTokens, effort, extraBody }) =>
    merge(
      {
        model,
        input: text,
        // Run in the background (which needs the interaction stored while it
        // runs; it's deleted once we have it).
        background: true,
        generation_config: { ...(maxOutputTokens && { max_output_tokens: maxOutputTokens }), ...(effort && { thinking_level: effort }) },
      },
      extraBody,
    ),

  // OpenRouter takes `reasoning: { effort }`; OpenAI's own chat API and most
  // servers that copy it take `reasoning_effort`.
  chat: ({ model, text, maxOutputTokens, effort, effortField = 'reasoning', stream = false, extraBody }) =>
    merge(
      {
        model,
        messages: [{ role: 'user', content: text }],
        ...(maxOutputTokens && { max_tokens: maxOutputTokens }),
        ...(effort && (effortField === 'reasoning' ? { reasoning: { effort } } : { reasoning_effort: effort })),
        ...(stream && { stream: true }),
      },
      extraBody,
    ),

  messages: ({ model, text, maxOutputTokens, effort, extraBody }) =>
    merge(
      {
        model,
        ...(maxOutputTokens && { max_tokens: maxOutputTokens }),
        ...(effort && { output_config: { effort } }),
        messages: [{ role: 'user', content: text }],
        // Streamed so a long answer can't hit an HTTP timeout.
        stream: true,
      },
      extraBody,
    ),
};

/** The body `styles[style]` would send for these options. */
export const requestBody = (style, options) => bodies[style](options);

/* Responses API (OpenAI, xAI) ----------------------------------------------- */

const FINISHED = new Set(['completed', 'incomplete', 'failed', 'cancelled']);

/** A streamed Responses answer: the finished response from its last event. */
async function streamedResponse(options) {
  const { url, headers, signal, retries } = options;
  const { response } = await request('POST', url, headers, bodies.responses(options), { signal, retries, timeoutMs: 0 });
  // A server that ignores `stream` answers with one JSON body after all.
  if (!(response.headers.get('content-type') ?? '').includes('event-stream')) return response.json();
  let data = null;
  await eachEvent(response, url, signal, (event) => {
    if (event.type === 'error') throw new ProviderError(`${new URL(url).host} sent an error mid-answer: ${String(event.message ?? event.error?.message ?? '').slice(0, 200)}`);
    if (event.response && FINISHED.has(event.response.status)) data = event.response;
  });
  if (!data) throw new ProviderError(`${new URL(url).host} closed the stream without an answer`);
  return data;
}

async function responses(options) {
  const { url, headers, model, statusUrl, signal, onStatus, retries } = options;
  const streamed = options.stream && !options.background;
  let data = streamed ? await streamedResponse(options) : await sendJson('POST', url, headers, bodies.responses(options), { signal, retries });
  if (streamed && (data.status === 'failed' || data.status === 'cancelled')) {
    throw new ProviderError(`${new URL(url).host} ${data.status} the response: ${JSON.stringify(data.error ?? {}).slice(0, 200)}`);
  }
  if (options.background && data.id) {
    data = await background(data, {
      at: statusAt(statusUrl || url, data.id),
      headers,
      running: (d) => d.status === 'queued' || d.status === 'in_progress',
      what: `${model} response ${data.id}`,
      signal,
      onStatus,
      retries,
    });
    if (data.status === 'failed' || data.status === 'cancelled') {
      throw new ProviderError(`${new URL(url).host} ${data.status} the response: ${JSON.stringify(data.error ?? {}).slice(0, 200)}`);
    }
  }
  // The answer is the text parts of the message items; reasoning items are skipped.
  const parts = (data.output ?? []).filter((item) => item.type === 'message').flatMap((item) => item.content ?? []);
  const refused = parts.some((part) => part.type === 'refusal') || data.incomplete_details?.reason === 'content_filter';
  return {
    text: parts.filter((part) => part.type === 'output_text').map((part) => part.text).join(''),
    ended: refused ? 'refused' : data.status === 'completed' ? 'complete' : 'truncated',
    id: data.id ?? null,
    servedModel: data.model ?? model,
    usage: { input: data.usage?.input_tokens ?? null, output: data.usage?.output_tokens ?? null },
  };
}

/* Google Gemini (Interactions API) ----------------------------------------- */

const SAFETY_CODES = new Set(['safety', 'jailbreak', 'prohibited_content', 'blocklist']);

async function interactions(options) {
  const { url, headers, model, statusUrl, signal, onStatus, retries } = options;
  // Gemini reports a safety block as a 400, not as an empty answer.
  const declined = (status, problem) => status === 400 && [problem?.code, problem?.status].some((value) => SAFETY_CODES.has(String(value).toLowerCase()));
  let data = await sendJson('POST', url, headers, bodies.interactions(options), { declined, signal, retries });
  if (!data.declined && data.id) {
    data = await background(data, {
      at: statusAt(statusUrl || url, data.id),
      headers,
      running: (d) => !d.declined && d.status === 'in_progress',
      what: `${model} interaction ${data.id}`,
      signal,
      onStatus,
      retries,
      declined,
    });
  }
  if (data.declined) {
    return { text: '', ended: 'refused', id: null, servedModel: model, usage: { input: null, output: null } };
  }
  // Model output steps hold the answer; thought steps are skipped.
  const answer = (data.steps ?? [])
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('');
  if (data.status !== 'completed' && data.status !== 'incomplete') {
    throw new ProviderError(`Gemini ended with status "${data.status}"`);
  }
  return {
    text: answer,
    ended: data.status === 'completed' ? 'complete' : 'truncated',
    id: data.id ?? null,
    servedModel: data.model ?? model,
    usage: { input: data.usage?.total_input_tokens ?? null, output: data.usage?.total_output_tokens ?? null },
  };
}

/* Chat completions (OpenRouter, and anything that copies OpenAI's chat API) -- */

const chatText = (content) => (Array.isArray(content) ? content.map((part) => part.text ?? '').join('') : (content ?? ''));
const chatEnded = (reason) => (reason === 'stop' ? 'complete' : reason === 'content_filter' ? 'refused' : 'truncated');

async function chat(options) {
  const { url, headers, model, stream = false, signal, onStatus, retries } = options;
  const { response } = await request('POST', url, headers, bodies.chat(options), { signal, retries, timeoutMs: stream ? 0 : timing.requestMs });
  const host = new URL(url).host;

  // A server that ignores `stream` answers with one JSON body after all.
  if (!stream || !(response.headers.get('content-type') ?? '').includes('event-stream')) {
    const data = await response.json();
    const choice = data.choices?.[0];
    const reason = choice?.finish_reason;
    // OpenRouter can report a failure inside a 200.
    if (!choice || data.error || reason === 'error') {
      throw new ProviderError(`${host} gave no answer: ${JSON.stringify(data.error ?? choice?.error ?? data).slice(0, 200)}`);
    }
    return {
      text: chatText(choice.message?.content),
      ended: chatEnded(reason),
      id: data.id ?? null,
      servedModel: data.model ?? model,
      usage: { input: data.usage?.prompt_tokens ?? null, output: data.usage?.completion_tokens ?? null },
    };
  }

  const answer = { text: '', reason: null, id: null, servedModel: model, usage: { input: null, output: null } };
  await eachEvent(response, url, signal, (chunk) => {
    const choice = chunk.choices?.[0];
    if (chunk.error || choice?.finish_reason === 'error') {
      throw new ProviderError(`${host} gave no answer: ${JSON.stringify(chunk.error ?? choice?.error ?? chunk).slice(0, 200)}`);
    }
    answer.id ??= chunk.id ?? null;
    if (chunk.model) answer.servedModel = chunk.model;
    if (chunk.usage) answer.usage = { input: chunk.usage.prompt_tokens ?? null, output: chunk.usage.completion_tokens ?? null };
    if (choice?.finish_reason) answer.reason = choice.finish_reason;
    const piece = chatText(choice?.delta?.content);
    if (piece) {
      answer.text += piece;
      onStatus?.('writing', answer.text.length);
    } else if (choice?.delta && !choice.finish_reason) {
      onStatus?.('thinking');
    }
  });
  if (!answer.reason && !answer.text) throw new ProviderError(`${host} closed the stream without an answer`);
  // No finish reason means the stream stopped mid-answer.
  return { text: answer.text, ended: answer.reason ? chatEnded(answer.reason) : 'truncated', id: answer.id, servedModel: answer.servedModel, usage: answer.usage };
}

/* Messages API (Anthropic, over fetch) -------------------------------------- */

export const ANTHROPIC_VERSION = '2026-10-21';

async function messages(options) {
  const { url, headers, model, signal, onStatus, retries } = options;
  const { response } = await request('POST', url, headers, bodies.messages(options), { signal, retries, timeoutMs: 0 });
  const host = new URL(url).host;

  const answer = { text: '', reason: null, id: null, servedModel: model, usage: { input: null, output: null } };
  await eachEvent(response, url, signal, (event) => {
    if (event.type === 'error') {
      throw new ProviderError(`${host} stopped the answer: ${event.error?.type ?? 'error'}: ${event.error?.message ?? ''}`.trim());
    }
    if (event.type === 'message_start') {
      answer.id = event.message?.id ?? null;
      answer.servedModel = event.message?.model ?? model;
      answer.usage.input = event.message?.usage?.input_tokens ?? null;
    } else if (event.type === 'content_block_delta') {
      if (event.delta?.type === 'text_delta') {
        answer.text += event.delta.text;
        onStatus?.('writing', answer.text.length);
      } else {
        onStatus?.('thinking');
      }
    } else if (event.type === 'message_delta') {
      if (event.delta?.stop_reason) answer.reason = event.delta.stop_reason;
      if (event.usage?.output_tokens != null) answer.usage.output = event.usage.output_tokens;
    }
  });
  if (!answer.reason && !answer.text) throw new ProviderError(`${host} closed the stream without an answer`);
  return {
    text: answer.text,
    ended: answer.reason === 'end_turn' ? 'complete' : answer.reason === 'refusal' ? 'refused' : 'truncated',
    id: answer.id,
    servedModel: answer.servedModel,
    usage: answer.usage,
  };
}

/**
 * One function per kind of API. Each takes
 *   { url, headers, model, text, maxOutputTokens, effort, extraBody, statusUrl, signal, onStatus, retries }
 * plus the options of its style (`background`, `asMessages`, `stream`, `effortField`).
 */
export const styles = { responses, interactions, chat, messages };

/* Presets ------------------------------------------------------------------- */

// Each API we can ask, with its address and how it takes the key. `via` ties
// a preset to the adapter of the same name in scripts/providers.mjs, which
// asks a model from bench.config.mjs with it.
export const presets = [
  { id: 'anthropic', via: 'anthropic', label: 'Anthropic (Messages API)', style: 'messages', url: 'https://api.anthropic.com/v1/messages', auth: 'x-api-key' },
  { id: 'openai', via: 'openai', label: 'OpenAI (Responses API)', style: 'responses', url: 'https://api.openai.com/v1/responses', auth: 'bearer', background: true },
  { id: 'gemini', via: 'gemini', label: 'Google Gemini (Interactions API)', style: 'interactions', url: 'https://generativelanguage.googleapis.com/v1beta/interactions', auth: 'x-goog-api-key' },
  // xAI has no background mode and closes a long plain request, so it streams.
  { id: 'xai', via: 'xai', label: 'xAI (Responses API)', style: 'responses', url: 'https://api.x.ai/v1/responses', auth: 'bearer', asMessages: true, stream: true },
  { id: 'openrouter', via: 'openrouter', label: 'OpenRouter (Chat Completions)', style: 'chat', url: 'https://openrouter.ai/api/v1/chat/completions', auth: 'bearer', stream: true },
  // OpenRouter held to the model's maker. Kimi's weights are open and
  // OpenRouter lists two dozen hosts for them, most at a lower precision;
  // Qwen4 Max gained a second host (Novita) the day it launched.
  // `provider.only` keeps the request on the maker's own endpoint, so the
  // model that answers is the one its maker serves. A preset's `extraBody`
  // is part of the request wherever the preset is used.
  {
    id: 'openrouter-moonshot',
    via: 'openrouter-moonshot',
    label: 'OpenRouter, served by Moonshot AI (Chat Completions)',
    style: 'chat',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    auth: 'bearer',
    stream: true,
    extraBody: { provider: { only: ['moonshotai/mxfp4'], allow_fallbacks: false } },
  },
  {
    id: 'openrouter-alibaba',
    via: 'openrouter-alibaba',
    label: 'OpenRouter, served by Alibaba (Chat Completions)',
    style: 'chat',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    auth: 'bearer',
    stream: true,
    extraBody: { provider: { only: ['alibaba'], allow_fallbacks: false } },
  },
  { id: 'custom-chat', label: 'Custom: OpenAI-compatible chat completions', style: 'chat', url: '', auth: 'bearer', stream: true, effortField: 'reasoning_effort' },
  { id: 'custom-responses', label: 'Custom: Responses-compatible', style: 'responses', url: '', auth: 'bearer' },
  { id: 'custom-messages', label: 'Custom: Anthropic-compatible', style: 'messages', url: '', auth: 'x-api-key' },
];

/**
 * The headers that carry the key. `auth` is 'bearer', the name of a header
 * that takes the bare key ('x-api-key', 'x-goog-api-key', or the caller's
 * own), or 'none'.
 */
export function authHeaders(auth, apiKey, style) {
  const headers = {};
  if (auth === 'bearer') headers.Authorization = `Bearer ${apiKey}`;
  else if (auth && auth !== 'none') headers[auth] = apiKey;
  if (style === 'messages') {
    headers['anthropic-version'] = ANTHROPIC_VERSION;
    // Anthropic only answers a browser that says it means to call directly.
    if (typeof window !== 'undefined') headers['anthropic-dangerous-direct-browser-access'] = 'true';
  }
  return headers;
}
