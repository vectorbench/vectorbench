// The owner's Codex account, through `codex app-server` (JSON-RPC over stdio):
// the plan's usage windows and its earned rate-limit resets, and spending one.
// The app-server runs with a Codex home of its own that holds only a link to
// the ChatGPT login, as the drawing runs do (harness/codex.mjs).
//
//   const limits = await readLimits();     // { rateLimits, rateLimitsByLimitId, rateLimitResetCredits }
//   const outcome = await useReset();      // 'reset' | 'alreadyRedeemed' | 'nothingToReset' | 'noCredit'

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const bin = () => process.env.CODEX_BIN || 'codex';

/** Sends one request to a fresh app-server and returns its result. */
export async function call(method, params, { timeoutMs = 60_000 } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'vb-codex-account-'));
  try {
    await symlink(join(process.env.CODEX_AUTH_HOME || join(homedir(), '.codex'), 'auth.json'), join(home, 'auth.json'));
    await writeFile(join(home, 'config.toml'), 'check_for_update_on_startup = false\n');
    return await new Promise((resolve, reject) => {
      const env = { PATH: process.env.PATH, HOME: process.env.HOME, TERM: 'dumb', CODEX_HOME: home };
      const child = spawn(bin(), ['app-server'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
      const timer = setTimeout(() => finish(new Error(`codex app-server did not answer ${method} within ${timeoutMs / 1000} s`)), timeoutMs);
      let stderr = '';
      let pending = '';
      let done = false;
      function finish(error, result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        child.kill('SIGTERM');
        error ? reject(error) : resolve(result);
      }
      child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-4000)));
      child.on('error', (error) => finish(error));
      child.on('close', (code) => finish(new Error(`codex app-server exited (${code}) before answering ${method}: ${stderr.trim().split('\n').at(-1) ?? ''}`)));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        pending += chunk;
        let newline;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message.id === 0) {
            if (message.error) return finish(new Error(`initialize: ${message.error.message}`));
            send({ method: 'initialized', params: {} });
            send({ method, id: 1, ...(params && { params }) });
          } else if (message.id === 1) {
            if (message.error) return finish(new Error(`${method}: ${message.error.message}`));
            finish(null, message.result);
          }
        }
      });
      send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'vectorbench', title: 'VectorBench drawing runs', version: '1.0.0' } } });
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** The plan's usage windows and earned resets. */
export const readLimits = () => call('account/rateLimits/read');

/** Spends one earned rate-limit reset. Returns the outcome. */
export async function useReset() {
  const result = await call('account/rateLimitResetCredit/consume', { idempotencyKey: randomUUID() });
  return result?.outcome ?? 'unknown';
}

/** How many earned resets are left (0 when the service doesn't say). */
export const resetsLeft = (limits) => limits?.rateLimitResetCredits?.availableCount ?? 0;

/** One line per usage window: "codex: 100% used, 300-min window, resets 11:54". */
export function describe(limits) {
  const lines = [];
  const buckets = limits?.rateLimitsByLimitId ?? (limits?.rateLimits ? { [limits.rateLimits.limitId ?? 'codex']: limits.rateLimits } : {});
  for (const [id, bucket] of Object.entries(buckets)) {
    for (const [which, window] of [['primary', bucket.primary], ['secondary', bucket.secondary]]) {
      if (!window) continue;
      const at = window.resetsAt ? new Date(window.resetsAt * 1000).toLocaleString() : 'unknown';
      lines.push(`${id} ${which}: ${window.usedPercent}% used of a ${window.windowDurationMins}-minute window, resets ${at}${bucket.rateLimitReachedType ? ` (${bucket.rateLimitReachedType})` : ''}`);
    }
  }
  lines.push(`earned resets available: ${resetsLeft(limits)}`);
  return lines.join('\n');
}

/**
 * Waits while the plan is at, or within a run of, its usage limit, so a Codex
 * run is not started only to be cut off partway (a run cut off is not an
 * answer, and its share of the plan is lost). Sleeps until the fullest window
 * resets. The thresholds match scripts/harness.mjs's Codex route: a run takes
 * about a fifth of the 5-hour window and a few percent of the week.
 */
export async function waitForPlan(say = () => {}, nearlyFull = { short: 80, week: 95 }) {
  for (;;) {
    let windows = [];
    try {
      const limits = await readLimits();
      windows = Object.values(limits?.rateLimitsByLimitId ?? {})
        .flatMap((b) => [b?.primary, b?.secondary])
        .filter((w) => w?.resetsAt && w.usedPercent >= (w.windowDurationMins > 1440 ? nearlyFull.week : nearlyFull.short));
    } catch (error) {
      say(`couldn't read the plan's usage (${error.message}); going ahead`);
      return;
    }
    if (!windows.length) return;
    const until = Math.max(...windows.map((w) => w.resetsAt * 1000)) + 60_000;
    say(`the ChatGPT plan is nearly at its limit; waiting until ${new Date(until).toLocaleString()}`);
    await new Promise((resolve) => setTimeout(resolve, Math.max(60_000, until - Date.now())));
  }
}
