// Chat Completions with the one tool, streamed: OpenRouter (Muse Spark, Kimi,
// Qwen) and anything that copies OpenAI's chat API.
//
// Each request is the plain run's (`bodies.chat` in src/model-apis.js: the
// same model, effort, output cap and provider pin) with the tool added and
// the conversation so far as its messages. No system message, no
// tool_choice. OpenRouter reports tokens and dollars in the last chunk of
// every stream without being asked (`usage: { include: true }` is
// deprecated and does nothing).
//
// What was found by asking the three models (17 November 2026):
// - The model's reasoning goes back in its assistant message as
//   `reasoning_details`. Muse Spark's is one encrypted item, and only that
//   item reaches the model again: a `reasoning` string is dropped. Kimi's
//   and Qwen's is plain text, streamed in fragments that have to be joined:
//   sent back as fragments they come to more tokens than the model wrote.
//   None of the three refuses a turn whose reasoning is left out; it is sent
//   so each keeps its own thinking from reply to reply.
// - Encrypted reasoning can only be read by the host that wrote it, and
//   OpenRouter routes a request that carries it back to that host. That
//   keeps a Muse Spark conversation on the host that gave its first reply
//   (Meta or Google Vertex) without a pin.
// - All three see an image in a user message that follows the tool
//   messages, and in the tool message itself. The user message is used: it
//   is the form every chat API takes.
// - Muse Spark answers 400 to a conversation holding a tool call whose
//   arguments are not valid JSON, so a call that can't be read is kept in
//   the conversation with `{}` for its arguments.

import { ProviderError, eachEvent, request, requestBody } from '../../src/model-apis.js';

const textOf = (content) => (Array.isArray(content) ? content.map((part) => part.text ?? '').join('') : (content ?? ''));
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The parts of a reasoning item that arrive in pieces.
const JOINED = new Set(['text', 'summary', 'data']);

/** Adds one streamed piece of reasoning: more of the last item (same type and index), or a new item. */
function addReasoning(details, piece) {
  const last = details.at(-1);
  const continues = last && piece.index != null && last.index === piece.index && last.type === piece.type && (piece.id == null || last.id == null || piece.id === last.id);
  if (!continues) {
    details.push({ ...piece });
    return;
  }
  for (const [key, value] of Object.entries(piece)) {
    if (JOINED.has(key) && typeof value === 'string' && typeof last[key] === 'string') last[key] += value;
    else if (value != null) last[key] = value;
  }
}

/** A call's arguments as an object, or null if they aren't one. */
function argumentsOf(call) {
  try {
    const parsed = JSON.parse(call.function.arguments);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** What the loop gets for one call: the command, or why there is none. */
function readCall(call, tool, cutShort) {
  const id = call.id;
  if (call.function.name !== tool.name) return { id, error: `This call was not run: there is no tool "${call.function.name}". The one tool is ${tool.name}.` };
  const given = argumentsOf(call);
  if (!given) {
    const why = cutShort ? ' The reply reached your output limit, which can cut a call short: write a long file in several commands.' : '';
    return { id, error: `This call was not run: its arguments were not a JSON object. Call ${tool.name} with {"command": "..."}.${why}` };
  }
  if (typeof given.command !== 'string') return { id, error: `This call was not run: its arguments had no "command" string. Call ${tool.name} with {"command": "..."}.` };
  return { id, command: given.command };
}

const usageOf = (usage) => ({
  input: usage?.prompt_tokens ?? 0,
  output: usage?.completion_tokens ?? 0,
  cached: usage?.prompt_tokens_details?.cached_tokens ?? 0,
  reasoning: usage?.completion_tokens_details?.reasoning_tokens ?? 0,
  // OpenRouter's `cost` is in dollars; other servers don't send one.
  ...(typeof usage?.cost === 'number' && { cost: usage.cost }),
});

/** The reply as it is kept in the conversation for the turns after it. */
function kept(message) {
  const calls = message.tool_calls?.map((call) => (argumentsOf(call) ? call : { ...call, function: { ...call.function, arguments: '{}' } }));
  // The reasoning goes back under the name it came by, unchanged.
  const reasoning = message.reasoning_details
    ? { reasoning_details: message.reasoning_details }
    : message.reasoning
      ? { reasoning: message.reasoning }
      : message.reasoning_content
        ? { reasoning_content: message.reasoning_content }
        : {};
  return { role: 'assistant', content: message.content || (calls ? null : ''), ...(calls && { tool_calls: calls }), ...reasoning };
}

export function open({ url, headers, model, effort, maxOutputTokens, effortField, extraBody, text, tool, signal, retries }) {
  const host = new URL(url).host;
  const tools = [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }];
  // Every message sent or received so far. A reply is added only once it
  // has arrived whole, so a failed ask() leaves this as it was.
  const messages = [{ role: 'user', content: text }];

  return {
    async ask() {
      const body = { ...requestBody('chat', { model, text, maxOutputTokens, effort, effortField, stream: true, extraBody }), messages, tools };
      const { response } = await request('POST', url, headers, body, { signal, retries, timeoutMs: 0 });

      const message = { role: 'assistant', content: '' };
      const reply = { id: null, model: null, provider: null, finish_reason: null, native_finish_reason: null, usage: null, message };
      const calls = [];
      const take = (chunk) => {
        const choice = chunk.choices?.[0];
        // OpenRouter reports a failure inside a 200, at the start or mid-answer.
        if (chunk.error || choice?.finish_reason === 'error') {
          throw new ProviderError(`${host} gave no answer: ${JSON.stringify(chunk.error ?? choice?.error ?? chunk).slice(0, 300)}`);
        }
        reply.id ??= chunk.id ?? null;
        if (chunk.model) reply.model = chunk.model;
        if (chunk.provider) reply.provider = chunk.provider;
        if (chunk.usage) reply.usage = chunk.usage;
        if (!choice) return;
        if (choice.finish_reason) {
          reply.finish_reason = choice.finish_reason;
          reply.native_finish_reason = choice.native_finish_reason ?? null;
        }
        const delta = choice.delta ?? choice.message ?? {};
        message.content += textOf(delta.content);
        for (const field of ['reasoning', 'reasoning_content']) {
          if (typeof delta[field] === 'string') message[field] = (message[field] ?? '') + delta[field];
        }
        for (const piece of delta.reasoning_details ?? []) addReasoning((message.reasoning_details ??= []), piece);
        // A call's id and name arrive once, its arguments in pieces, all under its index.
        (delta.tool_calls ?? []).forEach((piece, position) => {
          const call = (calls[piece.index ?? position] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
          if (piece.id) call.id = piece.id;
          if (piece.function?.name) call.function.name = piece.function.name;
          call.function.arguments += piece.function?.arguments ?? '';
        });
      };

      if ((response.headers.get('content-type') ?? '').includes('event-stream')) {
        await eachEvent(response, url, signal, take);
      } else {
        // A server that ignores `stream` answers with one JSON body: its message is read as one piece.
        take(await response.json().catch(() => ({})));
      }
      if (calls.some(Boolean)) message.tool_calls = calls.filter(Boolean);

      const made = message.tool_calls ?? [];
      const reason = reply.finish_reason;
      // No finish reason means the stream stopped early. Text that stops
      // early is a cut-off answer; nothing at all, or half a call, is a
      // lost reply, to be asked for again.
      if (!reason && !made.length && !message.content) throw new ProviderError(`${host} closed the stream without an answer`);
      if (!reason && made.some((call) => !argumentsOf(call))) throw new ProviderError(`${host} closed the stream in the middle of a tool call`);

      messages.push(kept(message));
      return {
        calls: made.map((call) => readCall(call, tool, reason === 'length')),
        text: message.content,
        ended: made.length || reason === 'tool_calls' ? 'calls' : reason === 'stop' ? 'complete' : reason === 'content_filter' ? 'refused' : 'truncated',
        id: reply.id,
        servedModel: reply.model ?? model,
        usage: usageOf(reply.usage),
        raw: reply,
      };
    },

    answer(results) {
      for (const result of results) messages.push({ role: 'tool', tool_call_id: result.id, content: result.text });
      // Many chat APIs take only text in a tool message, so the pictures
      // follow in one user message, each set under the command it came from.
      const parts = [];
      results.forEach((result, at) => {
        if (!result.images?.length) return;
        const what = result.images.length > 1 ? 'images' : 'image';
        parts.push({ type: 'text', text: results.length > 1 ? `The ${what} from command ${at + 1} of ${results.length}:` : `The ${what} from your command:` });
        for (const image of result.images) parts.push({ type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.data}` } });
      });
      if (parts.length) messages.push({ role: 'user', content: parts });
    },

    say(said) {
      messages.push({ role: 'user', content: said });
    },

    // Nothing is stored by the provider.
    async close() {},
  };
}
