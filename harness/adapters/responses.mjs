// The Responses API (OpenAI, xAI): the plain run's request (src/model-apis.js)
// with the one tool added, and the conversation carried one of two ways.
//
// - Chained (when the request runs in the background, as OpenAI's do): a
//   background response has to be stored while it runs, so each request
//   names the one before it with `previous_response_id` and sends only what
//   is new. The server keeps the reasoning and the cached prefix, and
//   nothing is resent. Every stored response is deleted by close(); the
//   shared `background()` helper deletes as soon as it has an answer, which
//   would break the chain, so the waiting is done here.
// - Replayed (xAI, which streams and stores nothing): every request sends the
//   whole conversation, the model's output items exactly as they came. A
//   reasoning item is only readable on the way back in when the request
//   asked for `reasoning.encrypted_content`; without it the model forgets
//   its own thinking between turns.
//
// Either way nothing is added to the conversation until a reply has arrived
// whole, so a dropped connection can simply be asked again.

import { ProviderError, eachEvent, merge, request, requestBody, sendJson, statusAt, timing } from '../../src/model-apis.js';

const FINISHED = new Set(['completed', 'incomplete', 'failed', 'cancelled']);
const running = (data) => data.status === 'queued' || data.status === 'in_progress';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Said for a call that was cut off or never got to run, so the conversation stays valid. */
const NOT_RUN = 'Not run: the reply ended before this call could be made.';

const failure = (host, data) => new ProviderError(`${host} ${data.status} the response: ${JSON.stringify(data.error ?? {}).slice(0, 200)}`);

/** An item as the API gave it, less any field it gave as null (those are refused when sent back). */
const asGiven = (item) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null));

/**
 * One tool call's arguments. They arrive as JSON text and nothing has checked
 * them, so they are read strictly: half an object is an error, not a shorter
 * command.
 */
function readCall(item, toolName) {
  const id = item.call_id;
  if (item.name !== toolName) return { id, error: `There is no tool named "${item.name}", so nothing was run. The only tool is ${toolName}, which takes {"command": "..."}.` };
  let input;
  try {
    input = JSON.parse(item.arguments);
  } catch {
    return { id, error: `The arguments of that call were not valid JSON, so nothing was run. They began: ${String(item.arguments).slice(0, 200)}` };
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { id, error: 'The arguments of that call were not a JSON object, so nothing was run. The tool takes {"command": "..."}.' };
  }
  if (typeof input.command !== 'string') return { id, error: 'That call had no "command" string, so nothing was run. The tool takes {"command": "..."}.' };
  return { id, command: input.command };
}

export function open({ url, headers, model, effort, maxOutputTokens, extraBody, background = false, stream = false, asMessages = false, statusUrl, text, tool }) {
  const host = new URL(url).host;
  const tools = [{ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters }];
  const chained = background;
  const streamed = stream && !background;

  const first = [{ role: 'user', content: text }];
  // Replayed: everything sent so far and every item the model gave back.
  const history = [];
  // Chained: the last reply's id, which the next request continues from.
  let previous = null;
  // What the next request adds: results, or a user message.
  let pending = first;
  // Calls of the last reply that will get no result from the loop (it was cut off).
  let dangling = [];
  // Every response of ours the provider is holding.
  const stored = new Set();

  const body = () => {
    // The plain run's fields, so the two can't drift apart; then the tool and the turns so far.
    const plain = requestBody('responses', { model, text, maxOutputTokens, effort, background, stream, asMessages });
    const turns = chained ? { ...(previous && { previous_response_id: previous }), input: pending } : { input: [...history, ...pending], include: ['reasoning.encrypted_content'] };
    return merge({ ...plain, ...turns, tools }, extraBody);
  };

  /** A response that has been started in the background, waited for. */
  async function wait(data) {
    const at = statusAt(statusUrl || url, data.id);
    const started = Date.now();
    try {
      while (running(data)) {
        if (Date.now() - started > timing.giveUpMs) throw new ProviderError(`${model} response ${data.id} was still running after ${timing.giveUpMs / 60000} minutes`);
        await sleep(timing.pollMs);
        data = await sendJson('GET', at, headers);
      }
    } catch (error) {
      // Tell the provider to stop thinking about something nobody will read.
      sendJson('POST', `${at}/cancel`, headers, undefined, { retries: 0 }).catch(() => {});
      throw error;
    }
    return data;
  }

  async function send() {
    if (streamed) {
      const { response } = await request('POST', url, headers, body(), { timeoutMs: 0 });
      // A server that ignores `stream` answers with one JSON body after all.
      if (!(response.headers.get('content-type') ?? '').includes('event-stream')) return response.json();
      let data = null;
      await eachEvent(response, url, undefined, (event) => {
        if (event.type === 'error') throw new ProviderError(`${host} sent an error mid-answer: ${String(event.message ?? event.error?.message ?? '').slice(0, 200)}`);
        if (event.response && FINISHED.has(event.response.status)) data = event.response;
      });
      if (!data) throw new ProviderError(`${host} closed the stream without an answer`);
      return data;
    }
    const data = await sendJson('POST', url, headers, body());
    // Stored from the moment it exists, so close() finds it even if waiting fails.
    if (chained && data.id) stored.add(data.id);
    return background && data.id ? wait(data) : data;
  }

  return {
    async ask() {
      const data = await send();
      if (data.status === 'failed' || data.status === 'cancelled') throw failure(host, data);
      if (!FINISHED.has(data.status)) throw new ProviderError(`${host} gave a response with status "${data.status}"`);

      const output = data.output ?? [];
      const parts = output.filter((item) => item.type === 'message').flatMap((item) => item.content ?? []);
      const items = output.filter((item) => item.type === 'function_call');
      const refused = parts.some((part) => part.type === 'refusal') || data.incomplete_details?.reason === 'content_filter';
      const ended = refused ? 'refused' : data.status === 'incomplete' ? 'truncated' : items.length ? 'calls' : 'complete';
      const calls = items.map((item) => readCall(item, tool.name));

      // Only a reply that stopped to call the tool has calls to run. One cut
      // off at its output cap may hold half a command, so none of its calls
      // are run, and the next request answers each with a note instead.
      if (chained) previous = data.id ?? previous;
      else history.push(...pending, ...output.map(asGiven));
      pending = [];
      dangling = ended === 'calls' ? [] : items.map((item) => ({ type: 'function_call_output', call_id: item.call_id, output: NOT_RUN }));
      pending.push(...dangling);

      const counts = data.usage ?? {};
      return {
        calls: ended === 'calls' ? calls : [],
        text: parts.filter((part) => part.type === 'output_text').map((part) => part.text).join(''),
        ended,
        id: data.id ?? null,
        servedModel: data.model ?? model,
        usage: {
          input: counts.input_tokens ?? 0,
          output: counts.output_tokens ?? 0,
          cached: counts.input_tokens_details?.cached_tokens ?? 0,
          reasoning: counts.output_tokens_details?.reasoning_tokens ?? 0,
        },
        raw: data,
      };
    },

    // Each result is one function_call_output, its pictures inside it (both
    // OpenAI and xAI take them there and the model sees them).
    answer(results) {
      pending = results.map((result) => ({
        type: 'function_call_output',
        call_id: result.id,
        output: [
          { type: 'input_text', text: result.text || '(no output)' },
          ...(result.images ?? []).map((image) => ({ type: 'input_image', image_url: `data:${image.mime};base64,${image.data}` })),
        ],
      }));
      dangling = [];
    },

    say(said) {
      pending = [...pending, { role: 'user', content: said }];
    },

    async close() {
      await Promise.all([...stored].map((id) => sendJson('DELETE', statusAt(statusUrl || url, id), headers, undefined, { retries: 1 }).catch(() => {})));
      stored.clear();
    },
  };
}
