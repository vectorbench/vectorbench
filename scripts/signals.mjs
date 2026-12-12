// How the trackers that feed Grok Bot are doing on the live site (worker/signals.js):
//
//   npm run signals            every source's last answer, the latest signals, the newsletter mailbox
//   npm run signals -- --all   also lists the sources that are fine
//
// Read-only. Exits 1 when a source is failing or has gone quiet, so it can be used as a check.
import { query } from './ops.mjs';

const all = process.argv.includes('--all');
const now = Date.now();
const ago = (ms) => {
  const minutes = Math.round((now - ms) / 60000);
  return minutes < 90 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`;
};
/** A source that hasn't been asked for this long has stopped, whatever its last answer was. */
const QUIET_MS = 60 * 60 * 1000;

const state = Object.fromEntries(
  query('vectorbench', `SELECT key, value FROM signal_state WHERE key IN ('models:health', 'news:meta', 'news:mailbox', 'news:mailbox-skipped')`).map((row) => [row.key, JSON.parse(row.value)]),
);
const problems = [];
const lines = [];
const look = (tracker, name, asked, ok, detail) => {
  const quiet = !(asked > now - QUIET_MS);
  if (!ok || quiet) problems.push(`${tracker} ${name}: ${!ok ? detail || 'failing' : `not asked since ${asked ? ago(asked) : 'ever'}`}`);
  if (all || !ok || quiet) lines.push(`  ${ok && !quiet ? 'ok  ' : 'FAIL'} ${tracker.padEnd(6)} ${name.padEnd(30)} ${asked ? ago(asked).padEnd(11) : 'never      '} ${detail ?? ''}`);
};
const models = state['models:health'] ?? {};
const news = state['news:meta'] ?? {};
for (const [name, one] of Object.entries(models)) look('models', name, one.asked, one.ok, one.ok ? `${one.n} ids` : one.error);
for (const [name, one] of Object.entries(news)) look('news', name, one.at, !one.fails, one.fails ? `failed ${one.fails} time(s) running` : `${one.n} items`);

console.log(`Sources: ${Object.keys(models).length} model lists, ${Object.keys(news).length} news pages, ${problems.length ? `${problems.length} with a problem` : 'all answering'}.`);
if (!Object.keys(models).length || !Object.keys(news).length) problems.push('a tracker has recorded nothing: is TRACK_OFF set, or the cron stopped?');
for (const line of lines) console.log(line);

const signals = query('vectorbench', `SELECT tracker, kind, lab, subject, sighting, first_seen_at, confirmed_at, told_at FROM signals ORDER BY id DESC LIMIT 10`);
console.log(`\nLatest signals (${signals.length ? 'newest first' : 'none yet'}):`);
for (const row of signals) {
  const told = row.told_at ? 'told the bot' : row.confirmed_at ? 'NOT TOLD YET' : 'waiting to be confirmed';
  console.log(`  ${row.first_seen_at.slice(0, 16).replace('T', ' ')}  ${row.kind.padEnd(12)} ${String(row.lab ?? '').padEnd(10)} ${row.sighting ? 'sighting  ' : ''}${String(row.subject).slice(0, 70)}  (${told})`);
}
const untold = signals.filter((row) => row.confirmed_at && !row.told_at && Date.parse(row.confirmed_at) < now - 10 * 60 * 1000);
if (untold.length) problems.push(`${untold.length} confirmed signal(s) not told to the bot after 10 minutes: is GROK_WEBHOOK_URL answering?`);

const mail = query('vectorbench-mail', `SELECT COUNT(*) AS n, MAX(received_at) AS latest FROM messages WHERE envelope_to = 'news@vectorbench.ai'`)[0];
console.log(`\nNewsletter mailbox (news@vectorbench.ai): ${mail.n} message(s)${mail.latest ? `, the latest ${ago(Date.parse(mail.latest))}` : ''}.`);
const skipped = state['news:mailbox-skipped'] ?? [];
for (const one of skipped.slice(-10)) console.log(`  passed over (${one.why}): ${one.from}  "${one.subject}"  ${one.at?.slice(0, 16).replace('T', ' ')}`);
if (skipped.some((one) => one.why === 'sender')) console.log('  A "sender" line from a lab\'s real newsletter address means SENDERS (worker/track-news.js) needs that address.');

if (problems.length) {
  console.log(`\nProblems:\n${problems.map((line) => `  - ${line}`).join('\n')}`);
  process.exit(1);
}
