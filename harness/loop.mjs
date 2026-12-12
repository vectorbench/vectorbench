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
 * The time budget's clock (since version 4, 12 December 2026): the run's
 * time less the time the model couldn't use. What isn't counted:
 *   suspended  the machine slept (the event loop stopped). Seen two ways: the
 *              wall clock ran ahead of the monotonic one, which stops in
 *              suspend on Linux and macOS, and a ticker that should fire
 *              every 5 s went much longer without firing.
 *   retry      a request that failed and was made again: the lost attempt and
 *              the wait before the next one.
 *   limit      waiting inside a run for a plan's or an API's rate limit.
 * Thinking, writing and the sandbox's commands all count, as before.
 * `now` is the wall clock; a stand-in clock (in tests) is also used as the
 * monotonic one, so a jump in it is time spent, not a suspend.
 */
export function budgetClock({ now = Date.now, monotonic, ticker: ticking } = {}) {
  const real = now === Date.now;
  ticking ??= real;
  monotonic ??= real ? () => performance.now() : now;
  const wall0 = now();
  const mono0 = monotonic();
  const paused = { suspended: 0, retry: 0, limit: 0 };
  const open = new Map(); // reason → [monotonic start, depth]
  let lastTick = wall0;
  let tickGaps = 0;

  const check = () => {
    if (!ticking) return;
    const at = now();
    if (at - lastTick > SUSPEND_GAP_MS) tickGaps += at - lastTick - TICK_MS;
    lastTick = at;
  };
  const ticker = ticking ? setInterval(check, TICK_MS) : null;
  ticker?.unref?.();

  const suspended = () => {
    if (!real) return 0;
    check();
    const drift = now() - wall0 - (monotonic() - mono0);
    return Math.max(tickGaps, drift > SUSPEND_GAP_MS ? drift : 0);
  };
  const openFor = (reason) => (open.has(reason) ? monotonic() - open.get(reason)[0] : 0);
  const pausedMs = () => paused.retry + paused.limit + openFor('retry') + openFor('limit');

  return {
    /** Milliseconds of the budget used. */
    elapsed: () => Math.max(0, now() - wall0 - suspended() - pausedMs()),
    /** Stops the clock for `reason` ('retry' or 'limit') until the returned function is called. */
    pause(reason) {
      const held = open.get(reason);
      if (held) held[1] += 1;
      else open.set(reason, [monotonic(), 1]);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const entry = open.get(reason);
        if (!entry || --entry[1] > 0) return;
        paused[reason] += monotonic() - entry[0];
        open.delete(reason);
      };
    },
    /** Takes `ms` already spent off the budget, for `reason`. */
    add(reason, ms) {
      if (ms > 0) paused[reason] += ms;
    },
    /** Seconds not counted, by reason; null when there were none. */
    pausedSeconds() {
      const seconds = { suspended: suspended(), retry: paused.retry + openFor('retry'), limit: paused.limit + openFor('limit') };
      for (const key of Object.keys(seconds)) {
        seconds[key] = Math.round(seconds[key] / 1000);
        if (!seconds[key]) delete seconds[key];
      }
      return Object.keys(seconds).length ? seconds : null;
    },
    /** Seconds since the start by the wall clock, paused time included. */
    wallSeconds: () => Math.round((now() - wall0) / 1000),
    stop: () => ticker && clearInterval(ticker),
  };
}

const TICK_MS = 5000;
const SUSPEND_GAP_MS = 30_000;

/** What a log says of the run's time: the budget's seconds, and what wasn't counted when something wasn't. */
export const timeSpent = (clock) => {
  const pausedSeconds = clock.pausedSeconds();
  return { seconds: Math.round(clock.elapsed() / 1000), ...(pausedSeconds && { pausedSeconds, wallSeconds: clock.wallSeconds() }) };
};

/**
 * Calls `onFire` once the budget clock passes `ms`, not counting paused time.
 * Returns a function that cancels it.
 */
export function budgetWatchdog(clock, ms, onFire) {
  let timer = null;
  const arm = () => {
    const left = ms - clock.elapsed();
    if (left <= 0) return onFire();
    timer = setTimeout(arm, Math.min(left, 60_000) + 50);
  };
  arm();
  return () => clearTimeout(timer);
}

/**
 * Runs one drawing. Returns
 *   { exit, replies, looks, seconds, usage, responseIds, servedModel, svg, transcript, raw }
 * `exit` is 'submitted', 'replies' or 'time' (budget spent), 'refused', or
 * 'no-commands'. A ProviderError means the API failed past its retries: the
 * run is not an answer and can be made again.
 */
export async function draw({ conversation, sandbox, limits, onReply, clock = budgetClock() }) {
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
    else if (clock.elapsed() >= limits.minutes * 60000) exit = 'time';
    if (exit) break;

    let turn;
    for (let attempt = 1; ; attempt++) {
      const asked = clock.elapsed();
      try {
        turn = await conversation.ask();
        break;
      } catch (error) {
        // A dropped connection loses the reply, not the conversation: ask again.
        // The lost attempt isn't the model's time.
        if (!(error instanceof ProviderError) || error.fatal || attempt >= ASK_ATTEMPTS) {
          clock.stop();
          throw error;
        }
        clock.add('retry', clock.elapsed() - asked);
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

    const budget = budgetLine(replies, 0, limits, clock.elapsed());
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
  clock.stop();
  return { exit, replies, looks, ...timeSpent(clock), usage, responseIds, servedModel, svg, transcript, raw };
}
