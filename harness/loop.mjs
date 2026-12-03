// The loop: ask the model, run the commands it calls, give back what they
// printed and showed, and stop when it submits or its budget is spent. The
// same for every model; what differs by provider is in harness/adapters/.
//
// A conversation (from an adapter) has:
//   ask()            → { calls: [{ id, command } | { id, error }], text, ended, id, servedModel, usage, raw }
//                      ended: 'calls' | 'complete' | 'refused' | 'truncated'
//                      usage: { input, output, cached, reasoning, cost? }  (input includes cached)
//   answer(results)  results: [{ id, text, images: [{ mime, data }] }], one per call, in order
//   say(text)        a plain user message, for a reply that ran no command
//   close()          forget anything the provider stored for this conversation

import { ProviderError } from '../src/model-apis.js';
import { cutOff, noCommand } from './request.mjs';

const ASK_ATTEMPTS = 3;

/** What the model reads back after a command. */
export function resultText(done, budget, limits) {
  let output = done.output;
  if (output.length > limits.outputChars) {
    const half = limits.outputChars / 2;
    output = `${output.slice(0, half)}\n[... ${output.length - limits.outputChars} characters left out; send long output to a file and read the part you need ...]\n${output.slice(-half)}`;
  }
  const status = done.timedOut ? `stopped after ${limits.commandSeconds} seconds` : `exit code ${done.code}`;
  return `${status}\n${output}${output.endsWith('\n') || !output ? '' : '\n'}[${budget}]`;
}

/** "reply 7 of 30, minute 12 of 60": what is used, so what is left is plain. */
export const budgetLine = (replies, startedAt, limits, now = Date.now()) =>
  `reply ${replies} of ${limits.replies}, minute ${Math.min(limits.minutes, Math.floor((now - startedAt) / 60000))} of ${limits.minutes}`;

/**
 * Runs one drawing. Returns
 *   { exit, replies, looks, seconds, usage, responseIds, servedModel, svg, transcript, raw }
 * `exit` is 'submitted', 'replies' or 'time' (budget spent), 'refused', or
 * 'no-commands'. A ProviderError means the API failed past its retries: the
 * run is not an answer and can be made again.
 */
export async function draw({ conversation, sandbox, limits, onReply }) {
  const startedAt = Date.now();
  const usage = { input: 0, output: 0, cached: 0, reasoning: 0, cost: 0 };
  const transcript = [];
  const raw = [];
  const responseIds = [];
  let servedModel = null;
  let replies = 0;
  let looks = 0;
  let misses = 0;
  let exit = null;

  while (!exit) {
    if (replies >= limits.replies) exit = 'replies';
    else if (Date.now() - startedAt >= limits.minutes * 60000) exit = 'time';
    if (exit) break;

    let turn;
    for (let attempt = 1; ; attempt++) {
      try {
        turn = await conversation.ask();
        break;
      } catch (error) {
        // A dropped connection loses the reply, not the conversation: ask again.
        if (!(error instanceof ProviderError) || error.fatal || attempt >= ASK_ATTEMPTS) throw error;
      }
    }
    replies += 1;
    for (const key of Object.keys(usage)) usage[key] += turn.usage?.[key] ?? 0;
    if (turn.id) responseIds.push(turn.id);
    servedModel = turn.servedModel ?? servedModel;
    raw.push(turn.raw ?? null);
    transcript.push({ role: 'model', id: turn.id ?? null, ended: turn.ended, text: turn.text ?? '', calls: turn.calls, usage: turn.usage ?? null, at: new Date().toISOString() });
    onReply?.({ replies, looks, turn });

    if (turn.ended === 'refused') {
      exit = 'refused';
      break;
    }
    if (!turn.calls.length) {
      misses += 1;
      if (misses >= limits.misses) {
        exit = 'no-commands';
        break;
      }
      const said = turn.ended === 'truncated' ? cutOff : noCommand;
      conversation.say(said);
      transcript.push({ role: 'harness', text: said });
      continue;
    }
    misses = 0;

    const budget = budgetLine(replies, startedAt, limits);
    const results = [];
    for (const call of turn.calls) {
      if (exit === 'submitted') {
        results.push({ id: call.id, text: 'Not run: the drawing was already submitted.', images: [] });
      } else if (call.error) {
        results.push({ id: call.id, text: `${call.error}\n[${budget}]`, images: [] });
      } else {
        const done = await sandbox.run(call.command);
        looks += done.images.length;
        results.push({ id: call.id, text: resultText(done, budget, limits), images: done.images });
        if (done.submitted) exit = 'submitted';
      }
    }
    transcript.push({ role: 'results', results });
    if (!exit) conversation.answer(results);
  }

  const svg = await sandbox.read('drawing.svg');
  await conversation.close?.().catch(() => {});
  usage.cost = usage.cost ? Math.round(usage.cost * 10000) / 10000 : null;
  return { exit, replies, looks, seconds: Math.round((Date.now() - startedAt) / 1000), usage, responseIds, servedModel, svg, transcript, raw };
}
