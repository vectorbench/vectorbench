// Puts a backup of the live database into the STAGING database, replacing
// what is there. This is the restore rehearsal, and the way to try a
// migration against real data before it reaches production.
//
//   npm run restore:staging                 the newest backup in R2
//   npm run restore:staging -- <r2 key>     e.g. d1/vectorbench/vectorbench-2026-11-16T052121Z.sql.gz
//   npm run restore:staging -- <file>       a .sql or .sql.gz on this machine
//
// It only ever writes to staging. Restoring production is done by hand,
// one deliberate command at a time: RUNBOOK.md.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { inspect, keyFor, restorable } from './backup.mjs';
import { BACKUPS, BUCKET, databaseFor, fail, query, seconds, wrangler } from './ops.mjs';

const ENV = 'staging';
const SOURCE = 'vectorbench';
const COUNTED = ['votes', 'entries', 'models', 'prompts'];

const started = Date.now();
const live = databaseFor();
const target = databaseFor(ENV);
// Belt and braces: the two environments must not share a database.
if (target.id === live.id || target.name === live.name) fail('The staging environment points at the live database. Nothing was touched.');

mkdirSync(BACKUPS, { recursive: true });
const fetchFromR2 = (key, file) => wrangler(['r2', 'object', 'get', `${BUCKET}/${key}`, '--file', file, '--remote']);

const wanted = process.argv[2] ?? 'latest';
let file;
let expected = null;
if (wanted !== 'latest' && existsSync(wanted)) {
  file = wanted;
} else {
  let key = wanted;
  if (wanted === 'latest') {
    const pointer = join(BACKUPS, '.latest.json');
    fetchFromR2(keyFor(SOURCE, 'latest.json'), pointer);
    const record = JSON.parse(readFileSync(pointer, 'utf8'));
    rmSync(pointer);
    key = record.key;
    expected = record.sha256;
  }
  file = join(BACKUPS, basename(key));
  fetchFromR2(key, file);
}

const bytes = readFileSync(file);
if (expected && createHash('sha256').update(bytes).digest('hex') !== expected) fail(`${file} doesn't match the SHA-256 recorded when it was made.`);
// Reordering is harmless on a backup that already was, and rescues a raw D1 export.
const sql = restorable((file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
const want = inspect(sql);
console.log(`Restoring ${basename(file)} into ${target.name} (${ENV})`);
console.log(`  it holds ${COUNTED.map((t) => `${want[t]} ${t}`).join(', ')}`);

// Empty the target, then load the export, which carries its own schema.
const execute = (name, statements) => {
  const path = join(BACKUPS, name);
  writeFileSync(path, statements);
  try {
    wrangler(['d1', 'execute', 'DB', '--remote', '--env', ENV, '--yes', '--file', path]);
  } finally {
    rmSync(path);
  }
};
const existing = query('DB', `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`, { env: ENV });
if (existing.length) {
  execute('.drop.sql', ['PRAGMA defer_foreign_keys = true;', ...existing.map((t) => `DROP TABLE IF EXISTS "${t.name}";`)].join('\n') + '\n');
}
execute('.restore.sql', sql);

const got = query('DB', `SELECT ${COUNTED.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`, { env: ENV })[0];
const wrong = COUNTED.filter((t) => got[t] !== want[t]);
if (wrong.length) fail(`Restored, but the counts are off: ${wrong.map((t) => `${t} ${got[t]} (expected ${want[t]})`).join(', ')}.`);
console.log(`  ${target.name} now holds the same. Done in ${seconds(started)}.`);

// And the site on top of it answers.
if (target.host) {
  try {
    const response = await fetch(`https://${target.host}/api/leaderboard`);
    const board = await response.json();
    console.log(`  https://${target.host}/api/leaderboard → ${response.status}, ${board.votes} votes`);
  } catch (error) {
    console.log(`  https://${target.host} didn't answer from this machine (${error.message}). The database is restored; check the site by hand.`);
  }
}
