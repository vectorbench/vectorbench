// Says whether anything new has been sent in since the last time it ran: a
// drawing waiting for review (from a partner) or a new person waiting to be
// accepted as a partner. A scheduled
// task runs it and alerts the owner when the first line starts with NEW.
//
//   node scripts/submission-watch.mjs            the live database
//   node scripts/submission-watch.mjs --peek     report, but don't remember it
//
// What it has already reported is kept in ~/.cache/vectorbench/submission-watch.json.
// The first run only takes note of what is there, and reports nothing.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STATE = process.env.SUBMISSION_WATCH_FILE || join(homedir(), '.cache', 'vectorbench', 'submission-watch.json');
const peek = process.argv.includes('--peek');

function query(sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '--json', '--command', sql], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

const drawings = query(
  `SELECT e.id, e.prompt_id, COALESCE(e.model_id, e.model_claim) AS model, e.credit_platform, e.credit_handle, e.partner_id IS NOT NULL AS partner
   FROM entries e WHERE e.status = 'pending' ORDER BY e.created_at`,
);
const people = query(`SELECT id, credit_platform, credit_handle, name FROM partners WHERE status = 'pending' ORDER BY created_at`);

let seen = null;
try {
  seen = JSON.parse(readFileSync(STATE, 'utf8'));
} catch {}
const known = new Set([...(seen?.drawings ?? []), ...(seen?.people ?? [])]);
const newDrawings = seen ? drawings.filter((d) => !known.has(d.id)) : [];
const newPeople = seen ? people.filter((p) => !known.has(p.id)) : [];

if (!peek) {
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify({ at: new Date().toISOString(), drawings: drawings.map((d) => d.id), people: people.map((p) => p.id) }) + '\n');
}

const who = (row) => (row.credit_handle ? `${row.credit_platform === 'x' ? '@' : ''}${row.credit_handle}` : 'someone');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

if (!newDrawings.length && !newPeople.length) {
  console.log(`nothing new (${plural(drawings.length, 'drawing')} waiting, ${plural(people.length, 'person').replace('persons', 'people')} waiting)${seen ? '' : '; first run, noted what is there'}`);
} else {
  const parts = [];
  if (newDrawings.length) {
    const by = [...new Set(newDrawings.map(who))].slice(0, 3).join(', ');
    const models = [...new Set(newDrawings.map((d) => d.model))].slice(0, 3).join(', ');
    parts.push(`${plural(newDrawings.length, 'new drawing')} from ${by} (${models})`);
  }
  if (newPeople.length) parts.push(`${plural(newPeople.length, 'new partner')} to accept: ${newPeople.map(who).slice(0, 3).join(', ')}`);
  console.log(`NEW: VectorBench: ${parts.join('; ')}. ${plural(drawings.length, 'drawing')} waiting in all.`.slice(0, 195));
  console.log('Review: npm run arena -- partners --remote; npm run arena -- partners pending --remote; npm run arena -- pending --remote');
}
