// Anthropic's Messages API: the plain run's request (src/model-apis.js) with
// the one tool added, and the whole conversation sent again on every turn.
//
// The API keeps nothing between requests, so three things are ours to get
// right:
// - A reply's blocks go back exactly as they came. A thinking block is signed
//   against everything before it, and a request that changes or drops one in
//   the middle of the conversation is refused.
// - The last block of each request is marked for the cache, so the next
//   request reads the turns before it at a fraction of the price instead of
//   paying for them again.
// - Nothing is added to the conversation until a reply has arrived whole, so
//   a dropped connection can simply be asked again.

import { ProviderError, eachEvent, merge, request, requestBody } from '../../src/model-apis.js';

// Kept for five minutes from the start of the request that wrote or last read
// it. A reply that takes longer than that to write misses it.
const CACHE = { type: 'ephemeral' };

const ENDED = { tool_use: 'calls', end_turn: 'complete', refusal: 'refused' };

const isThinking = (block) => block.type === 'thinking' || block.type === 'redacted_thinking';

/** The messages with the cache mark on the last block of the last one, and on no other. */
function marked(messages) {
  const last = messages.at(-1);
  const content = [...last.content.slice(0, -1), { ...last.content.at(-1), cache_control: CACHE }];
  return [...messages.slice(0, -1), { ...last, content }];
}

/**
 * What can be kept of a reply whose tool calls will get no results (it was
 * cut off, or stopped for another reason): the blocks before its first call,
 * less any thinking left at the end. Cutting from the end leaves the blocks
 * before the cut exactly as the model wrote them.
 */
function withoutCalls(content) {
  const firstCall = content.findIndex((block) => block.type === 'tool_use');
  const kept = firstCall < 0 ? [...content] : content.slice(0, firstCall);
  while (kept.length && (isThinking(kept.at(-1)) || (kept.at(-1).type === 'text' && !kept.at(-1).text.trim()))) kept.pop();
  return kept;
}

/** Reads a streamed reply into the message a request without `stream` would have returned. */
async function assemble(response, url) {
  const host = new URL(url).host;
  let message = null;
  const blocks = [];
  const inputs = [];
  await eachEvent(response, url, undefined, (event) => {
    if (event.type === 'error') {
      throw new ProviderError(`${host} stopped the answer: ${event.error?.type ?? 'error'}: ${event.error?.message ?? ''}`.trim());
    }
    if (event.type === 'message_start') {
      message = { ...event.message };
    } else if (event.type === 'content_block_start') {
      blocks[event.index] = { ...event.content_block };
    } else if (event.type === 'content_block_delta') {
      const block = blocks[event.index];
      const delta = event.delta ?? {};
      if (!block) return;
      if (delta.type === 'text_delta') block.text = (block.text ?? '') + delta.text;
      else if (delta.type === 'thinking_delta') block.thinking = (block.thinking ?? '') + delta.thinking;
      else if (delta.type === 'signature_delta') block.signature = delta.signature;
      else if (delta.type === 'input_json_delta') inputs[event.index] = (inputs[event.index] ?? '') + delta.partial_json;
    } else if (event.type === 'message_delta' && message) {
      Object.assign(message, event.delta);
      // Running totals; a count this event leaves out keeps the value it started with.
      const counted = Object.entries(event.usage ?? {}).filter(([, value]) => value != null);
      message.usage = { ...message.usage, ...Object.fromEntries(counted) };
    }
  });
  // Every finished reply says why it stopped; without that the stream was cut.
  if (!message?.stop_reason) throw new ProviderError(`${host} closed the stream before the reply finished`);
  return { message, blocks, inputs };
}

/**
 * One tool call's arguments, as the model wrote them. They arrive as JSON
 * text in pieces and nothing has checked them, so they are read strictly
 * here: half an object is an error, not a shorter command.
 */
function readCall(block, json) {
  let input = block.input ?? {};
  if (json) {
    try {
      input = JSON.parse(json);
    } catch {
      return { input: {}, error: `The arguments of that call were not valid JSON, so nothing was run. They began: ${json.slice(0, 200)}` };
    }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { input: {}, error: 'The arguments of that call were not a JSON object, so nothing was run. The tool takes {"command": "..."}.' };
  }
  if (typeof input.command !== 'string') return { input, error: 'That call had no "command" string, so nothing was run. The tool takes {"command": "..."}.' };
  return { input, command: input.command };
}

export function open({ url, headers, model, effort, maxOutputTokens, extraBody, text, tool }) {
  const tools = [{ name: tool.name, description: tool.description, input_schema: tool.parameters }];
  // The conversation as the API is sent it, less the cache mark.
  const messages = [{ role: 'user', content: [{ type: 'text', text }] }];
  // The last reply's calls whose arguments couldn't be read: their results are errors.
  let unread = new Set();

  // The plain run's fields, so the two can't drift apart; then the tool and the turns so far.
  const body = () => merge({ ...requestBody('messages', { model, text, maxOutputTokens, effort }), tools, messages: marked(messages) }, extraBody);

  return {
    async ask() {
      const { response } = await request('POST', url, headers, body(), { timeoutMs: 0 });
      const { message, blocks, inputs } = await assemble(response, url);

      const ended = ENDED[message.stop_reason] ?? 'truncated';
      const content = [];
      const record = [];
      const calls = [];
      const failed = new Set();
      blocks.forEach((block, index) => {
        if (!block) return;
        if (block.type !== 'tool_use') {
          content.push(block);
          record.push(block);
          return;
        }
        const call = readCall(block, inputs[index]);
        content.push({ ...block, input: call.input });
        // The record keeps arguments that couldn't be read as they arrived.
        record.push({ ...block, input: call.input, ...(call.error && inputs[index] && { partial_json: inputs[index] }) });
        if (call.error) failed.add(block.id);
        calls.push(call.error ? { id: block.id, error: call.error } : { id: block.id, command: call.command });
      });

      // Only a reply that stopped to call the tool has calls to run. One cut
      // off at its output cap may hold half a command, and none of its calls
      // will be answered, so none can stay in the conversation.
      const called = ended === 'calls';
      const kept = called ? content : ended === 'refused' ? [] : withoutCalls(content);
      if (kept.length) messages.push({ role: 'assistant', content: kept });
      unread = called ? failed : new Set();

      const counts = message.usage ?? {};
      const cached = counts.cache_read_input_tokens ?? 0;
      return {
        calls: called ? calls : [],
        text: content
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join(''),
        ended,
        id: message.id ?? null,
        servedModel: message.model ?? model,
        usage: {
          // `input_tokens` is only what the cache neither held nor took.
          input: (counts.input_tokens ?? 0) + (counts.cache_creation_input_tokens ?? 0) + cached,
          output: counts.output_tokens ?? 0,
          cached,
          reasoning: counts.output_tokens_details?.thinking_tokens ?? 0,
        },
        raw: { ...message, content: record },
      };
    },

    // All of a reply's results go in one message: split across several, the
    // model learns to stop making more than one call at a time.
    answer(results) {
      messages.push({
        role: 'user',
        content: results.map((result) => ({
          type: 'tool_result',
          tool_use_id: result.id,
          content: [
            ...(result.text ? [{ type: 'text', text: result.text }] : []),
            ...(result.images ?? []).map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } })),
          ],
          ...(unread.has(result.id) && { is_error: true }),
        })),
      });
      unread = new Set();
    },

    say(said) {
      messages.push({ role: 'user', content: [{ type: 'text', text: said }] });
    },

    // Nothing is stored on Anthropic's side to delete.
    async close() {},
  };
}
