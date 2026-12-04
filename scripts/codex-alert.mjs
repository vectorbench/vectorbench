// Tells the owner when the ChatGPT plan's Codex meter has refreshed while
// Codex drawings are still waiting (owner's request, 19 Nov 2026). The redraw
// queue (vb-redraw-v3.service) resumes on its own; this is only the alert.
//
//   node scripts/codex-alert.mjs            watch: check every 10 minutes, alert on a refresh
//   node scripts/codex-alert.mjs --once     print the meter and what's waiting, alert nothing
//   node scripts/codex-alert.mjs --test     send one test alert
//
// "Blocked" means a window is at or past the point where the harness waits
// (scripts/harness.mjs: 80% of the 5-hour window, 95% of the week). An alert
// goes out when the meter goes from blocked to clear, and again when a window
// resets while drawings are waiting. Run by vb-codex-alert.service.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, readLimits } from '../harness/codex-account.mjs';
import { prompts } from '../bench.config.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = join(ROOT, 'harness/trial-redraw-v3');
const MODELS = ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6-astra'];
const LIMIT = { short: 80, week: 95 };
const EVERY = 10 * 60_000;

const args = process.argv.slice(2);
const stamp = () => new Date().toLocaleString('sv-SE');
const say = (line) => console.log(`${stamp()} ${line}`);

function waiting() {
  return MODELS.map((m) => ({ m, left: prompts.filter((p) => !existsSync(join(OUT, 'log', p.id, `${m}.json`))).length })).filter((r) => r.left);
}

function windows(limits) {
  return Object.values(limits?.rateLimitsByLimitId ?? {})
    .flatMap((b) => [b?.primary, b?.secondary])
    .filter(Boolean)
    .map((w) => ({ ...w, week: w.windowDurationMins > 1440, blocked: w.usedPercent >= (w.windowDurationMins > 1440 ? LIMIT.week : LIMIT.short) }));
}

function alert(title, body) {
  say(`ALERT ${title}: ${body}`);
  execFile('notify-send', ['--app-name=VectorBench', '--urgency=normal', '--icon=dialog-information', title, body], (error) => {
    if (error) say(`notify-send failed: ${error.message}`);
  });
}

const summary = (left) => left.map((r) => `${r.m} ${r.left} left`).join(', ');
const meter = (ws) => ws.map((w) => `${w.week ? 'week' : '5-hour'} ${w.usedPercent}%`).join(', ');

if (args.includes('--test')) {
  alert('Codex alert test', 'This is how a Codex meter refresh will look.');
  await new Promise((r) => setTimeout(r, 1000));
  process.exit(0);
}

let wasBlocked = null;
let lastResets = null;
for (;;) {
  try {
    const limits = await readLimits();
    const ws = windows(limits);
    const left = waiting();
    const blocked = ws.some((w) => w.blocked);
    const resets = ws.map((w) => w.resetsAt).join(',');
    if (args.includes('--once')) {
      console.log(describe(limits));
      console.log(left.length ? `waiting: ${summary(left)}` : 'nothing waiting');
      process.exit(0);
    }
    say(`${meter(ws)}${blocked ? ' (blocked)' : ''}; ${left.length ? summary(left) : 'nothing waiting'}`);
    if (left.length) {
      if (wasBlocked === true && !blocked) {
        alert('Codex meter refreshed', `Ready for the next Codex session (${meter(ws)}). Waiting: ${summary(left)}.`);
      } else if (wasBlocked === false && lastResets && resets !== lastResets && !blocked) {
        alert('Codex window reset', `A Codex usage window reset (${meter(ws)}). Waiting: ${summary(left)}.`);
      }
    }
    wasBlocked = blocked;
    lastResets = resets;
  } catch (error) {
    say(`couldn't read the meter: ${error.message}`);
  }
  await new Promise((r) => setTimeout(r, EVERY));
}
