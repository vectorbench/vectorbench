// Google Gemini over the Interactions API, for the harness.
//
// Every turn runs in the background and is polled, as plain runs do
// (src/model-apis.js): the request returns at once with an id, so no
// connection sits silent while the model thinks. That silence is what lost
// every Gemini run in the first trial.
//
// Turns are chained with `previous_interaction_id`: Google keeps the
// conversation, the model's thoughts and their signatures, and each request
// carries only what is new (the results of the last reply's calls, with
// their pictures inside the function result). The tool and
// `generation_config` apply to one interaction only, so they go with every
// request. Nothing is deleted until close(), since every later turn reads
// the ones before it.
//
// A reply cut off at its output cap (status `incomplete`) can't be chained
// to: the API answers "previous_interaction_id must point to a completed
// interaction". So the next request chains to the last reply that can be,
// and resends what came after it: what was sent, and the cut-off reply's
// steps exactly as received, thoughts included. Like the other adapters, a
// cut-off reply's calls are not run (one may be half a command); each is
// answered with a note so the replayed conversation stays whole.
//
// Facts from the API itself (17 November 2026, gemini-4-hydrogen):
// - A reply that calls the tool ends with status `requires_action`, not
//   `completed`, and can be chained to.
// - GET /interactions/{id} lists the steps we sent (user_input,
//   function_result, pictures and all) before the model's own (thought,
//   model_output, function_call). It does not repeat earlier interactions.
// - Thought steps carry only a signature (no summary unless asked for).
// - A picture inside a function result is billed as image tokens and the
//   model describes it correctly afterwards.
// - usage: total_tokens = total_input_tokens + total_output_tokens +
//   total_thought_tokens, so thoughts are not inside total_output_tokens.
// - A cut-off reply can come back with no model steps at all, just usage.
// - An `incomplete` reply carries a `continuation_token` that would let the
//   model go on past its cap. It isn't used: the cap is the cap.
// - DELETE answers 200 `{}`, again for an id already deleted; GET then 404s.

import { ProviderError, merge, requestBody, sendJson, statusAt, timing } from '../../src/model-apis.js';

// Google's "generation blocked" codes (docs: API errors). One comes as a 400
// on the request or, in the background, as a failed interaction's error code.
const BLOCKED = new Set(['safety', 'jailbreak', 'recitation', 'language', 'prohibited_content', 'spii', 'blocklist', 'content_blocked']);
const blocked = (problem) => [problem?.code, problem?.status, problem?.reason].some((value) => BLOCKED.has(String(value).toLowerCase()));
const declined = (status, problem) => status === 400 && blocked(problem);

const ENDED = new Set(['completed', 'requires_action', 'incomplete']);
// How often a retry looks again at a reply already asked for before asking afresh.
const LOOKS = 2;

/** The answer to a call of a cut-off reply, which is not run. */
const NOT_RUN = 'Not run: the reply ended before this call could be made.';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const userInput = (text) => ({ type: 'user_input', content: [{ type: 'text', text }] });
const isInput = (step) => step.type === 'user_input' || step.type === 'function_result';

/** The model's own steps: those after the last one we sent. */
function modelSteps(steps = []) {
  return steps.slice(steps.findLastIndex(isInput) + 1);
}

// Thought tokens are counted apart from output tokens here (total_tokens =
// input + output + thought) and billed as output, so `output` is both added
// together, as harness/prices.mjs prices it. `total_input_tokens` includes
// the cached ones.
function usageOf(usage = {}) {
  const reasoning = usage.total_thought_tokens ?? 0;
  return { input: usage.total_input_tokens ?? 0, output: (usage.total_output_tokens ?? 0) + reasoning, cached: usage.total_cached_tokens ?? 0, reasoning };
}

/** One call of a reply, as the loop takes it. */
function readCall(step, toolName) {
  if (step.name !== toolName) return { id: step.id, error: `There is no tool named "${step.name}", so nothing was run. The only tool is ${toolName}, which takes {"command": "..."}.` };
  const command = step.arguments?.command;
  if (typeof command !== 'string') return { id: step.id, error: `That call had no "command" string, so nothing was run. The tool takes {"command": "..."}. It sent: ${JSON.stringify(step.arguments ?? null).slice(0, 200)}` };
  return { id: step.id, command };
}

export function open({ url, headers, model, effort, maxOutputTokens, extraBody, statusUrl, text, tool }) {
  const at = (id) => statusAt(statusUrl || url, id);
  const declaration = { type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters };

  let anchor = null; // the last reply the next request can chain to
  let tail = []; // steps since the anchor: cut-off replies and what they answered
  let pending = [userInput(text)]; // what the next request adds
  let names = new Map(); // call id → the function name it used, which its result repeats
  let flight = null; // a reply asked for and not yet read: { id, data, misses }
  const stored = new Set(); // every interaction created, for close()

  const cancel = (id) => sendJson('POST', `${at(id)}/cancel`, headers, undefined, { retries: 0 }).catch(() => {});

  function body(input) {
    // A lone first message goes as a string, as a plain run sends it.
    const lone = !anchor && input.length === 1 && input[0].type === 'user_input';
    const plain = requestBody('interactions', { model, text: lone ? input[0].content[0].text : input, maxOutputTokens, effort });
    return merge({ ...plain, ...(anchor && { previous_interaction_id: anchor }), tools: [declaration] }, extraBody);
  }

  /** Polls the reply in flight until it has ended. Quick at first: most turns are short, and there are thirty of them. */
  async function landed() {
    const started = Date.now();
    for (let polls = 0; !flight.data.declined && flight.data.status === 'in_progress'; polls++) {
      if (Date.now() - started > timing.giveUpMs) {
        const { id } = flight;
        cancel(id);
        flight = null;
        throw new ProviderError(`${model} interaction ${id} was still running after ${timing.giveUpMs / 60000} minutes`);
      }
      await sleep(Math.min(timing.pollMs, 1000 * 2 ** polls));
      flight.data = await sendJson('GET', at(flight.id), headers, undefined, { declined });
    }
    return flight.data;
  }

  function refused(raw, usage) {
    flight = null;
    return { calls: [], text: '', ended: 'refused', id: raw?.id ?? null, servedModel: raw?.model ?? model, usage: usageOf(usage), raw };
  }

  async function ask() {
    const sent = [...tail, ...pending];

    // After a failed poll the reply may still arrive, and a long think is
    // not thrown away for a network blip: look again before asking again.
    if (flight && flight.misses >= LOOKS) {
      cancel(flight.id);
      flight = null;
    }
    if (!flight) {
      const first = await sendJson('POST', url, headers, body(sent), { declined });
      if (first.declined) return refused(first.declined);
      if (!first.id) throw new ProviderError(`Gemini started no interaction: ${JSON.stringify(first).slice(0, 200)}`);
      stored.add(first.id);
      flight = { id: first.id, data: first, misses: 0 };
    }

    let data;
    try {
      data = await landed();
    } catch (error) {
      if (flight) flight.misses += 1;
      throw error;
    }
    flight = null;
    if (data.declined) return refused(data.declined);
    if (data.status === 'failed' && blocked(data.error)) return refused(data, data.usage);
    if (!ENDED.has(data.status)) {
      throw new ProviderError(`Gemini ended with status "${data.status}"${data.error ? `: ${JSON.stringify(data.error).slice(0, 200)}` : ''}`);
    }

    const steps = modelSteps(data.steps);
    const called = steps.filter((step) => step.type === 'function_call');
    const cut = data.status === 'incomplete';

    // The reply is whole: only now does the conversation move on.
    if (cut) {
      const unanswered = called.map((step) => ({ type: 'function_result', name: step.name, call_id: step.id, result: [{ type: 'text', text: NOT_RUN }] }));
      tail = [...sent, ...steps, ...unanswered];
    } else {
      anchor = data.id;
      tail = [];
    }
    pending = [];
    names = new Map(called.map((step) => [step.id, step.name]));

    // Only a reply that stopped to call the tool has calls to run.
    const calls = cut ? [] : called.map((step) => readCall(step, tool.name));
    return {
      calls,
      text: steps
        .filter((step) => step.type === 'model_output')
        .flatMap((step) => step.content ?? [])
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join(''),
      ended: cut ? 'truncated' : calls.length ? 'calls' : 'complete',
      id: data.id ?? null,
      servedModel: data.model ?? model,
      usage: usageOf(data.usage),
      raw: data,
    };
  }

  return {
    ask,

    answer(results) {
      pending = results.map((result) => ({
        type: 'function_result',
        name: names.get(result.id) ?? tool.name,
        call_id: result.id,
        // A picture goes inside the result of the call that made it.
        result: [{ type: 'text', text: result.text || '(no output)' }, ...(result.images ?? []).map((image) => ({ type: 'image', mime_type: image.mime, data: image.data }))],
      }));
    },

    say(message) {
      pending = [...pending, userInput(message)];
    },

    async close() {
      try {
        if (flight) await cancel(flight.id);
        flight = null;
        await Promise.all([...stored].map((id) => sendJson('DELETE', at(id), headers, undefined, { retries: 1 }).catch(() => {})));
        stored.clear();
      } catch {}
    },
  };
}
