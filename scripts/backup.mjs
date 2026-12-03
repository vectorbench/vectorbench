// Backs up the live databases: exports each one in full, checks the export,
// and stores it in the R2 bucket `vectorbench-backups`.
//
//   npm run backup                    both databases, to R2 (a copy stays in .cache/backups)
//   npm run backup -- --local-only    no upload; for when R2 is the thing that's broken
//   npm run backup -- --only vectorbench
//   npm run backup -- --latest        what the newest backup in R2 is, and how old;
//                                     fails if any database's is over 36 hours old
//
// In the bucket:
//   d1/<database>/<database>-<UTC time>.sql.gz   one per backup, deleted after a year
//   d1/<database>/latest.json                    which of those is newest, and its SHA-256
//
// Runs nightly from .github/workflows/backup.yml, and by `npm run deploy`
// before it applies a migration. Getting one back: RUNBOOK.md.
//
// What is stored is not D1's export as it comes. D1 writes each table's rows
// straight after the table, so rows of `entries` come before the `invites`
// table they refer to exists, and loading the file stops there. The export
// is reordered (every table first, then the rows) and then actually loaded
// into a scratch SQLite database, so every backup kept is one that restores.
//
// D1 also keeps its own history (Time Travel, 30 days); that is the first
// thing to reach for. These files are the copy that survives losing the
// database itself, and anything older than 30 days.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { BACKUPS, BUCKET, ROOT, fail, query, seconds, size, stamp, wrangler } from './ops.mjs';

// `count` is the table whose rows are counted to check the export is whole.
export const DATABASES = [
  { name: 'vectorbench', cwd: ROOT, count: 'votes' },
  { name: 'vectorbench-mail', cwd: join(ROOT, 'workers/mail'), count: 'messages' },
];
const KEEP_LOCAL = 10;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const keyFor = (name, file) => `d1/${name}/${file}`;

/**
 * The statements in a SQL file. A `;` only ends a statement outside strings,
 * quoted names and comments: drawings are full of `;` and `--`, and the
 * schema's comments are full of apostrophes.
 */
export function splitSql(sql) {
  const statements = [];
  let start = 0;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      // A doubled quote inside is an escaped quote; skipping it pairwise lands on the real end.
      for (i++; i < sql.length && sql[i] !== c; i++);
    } else if (c === '-' && sql[i + 1] === '-') {
      i = sql.indexOf('\n', i);
      if (i === -1) break;
    } else if (c === '/' && sql[i + 1] === '*') {
      i = sql.indexOf('*/', i + 2);
      if (i === -1) break;
      i += 1;
    } else if (c === ';') {
      statements.push(sql.slice(start, i).trim());
      start = i + 1;
    }
  }
  const rest = sql.slice(start).trim();
  if (rest) statements.push(rest);
  return statements.filter(Boolean);
}

/** A D1 export with every table created before any row is inserted. */
export function restorable(sql) {
  const first = [];
  const tables = [];
  const rest = [];
  for (const statement of splitSql(sql)) {
    if (/^PRAGMA\b/i.test(statement)) first.push(statement);
    else if (/^CREATE TABLE\b/i.test(statement)) tables.push(statement);
    else rest.push(statement);
  }
  return [...first, ...tables, ...rest].map((statement) => `${statement};\n`).join('');
}

/**
 * Loads a backup into an empty in-memory database, the way a restore would,
 * and returns how many rows each table ended up with. Throws if it doesn't
 * load, or if a row refers to one that isn't there.
 */
export function inspect(sql) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('BEGIN');
    db.exec(sql);
    db.exec('COMMIT');
    const broken = db.prepare('PRAGMA foreign_key_check').all();
    if (broken.length) throw new Error(`${broken.length} rows refer to rows that are missing (first: ${broken[0].table} → ${broken[0].parent}).`);
    const names = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
    return Object.fromEntries(names.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n]));
  } finally {
    db.close();
  }
}

export function backup(db, { upload = true } = {}) {
  const started = Date.now();
  mkdirSync(BACKUPS, { recursive: true });
  const rows = () => query(db.name, `SELECT COUNT(*) AS n FROM ${db.count}`, { cwd: db.cwd })[0].n;

  const base = `${db.name}-${stamp()}`;
  const sqlFile = join(BACKUPS, `${base}.sql`);
  const before = rows();
  wrangler(['d1', 'export', db.name, '--remote', '--output', sqlFile], { cwd: db.cwd });
  const after = rows();

  // Proof that it restores, and that it has every row that was there throughout.
  const sql = restorable(readFileSync(sqlFile, 'utf8'));
  let rowsByTable;
  try {
    rowsByTable = inspect(sql);
  } catch (error) {
    throw new Error(`${db.name}: the export doesn't load back into a database, so it wasn't kept.\n${error.message}`);
  }
  const tables = Object.keys(rowsByTable).length;
  const exported = rowsByTable[db.count];
  if (exported === undefined) throw new Error(`${db.name}: the export has no ${db.count} table in it.`);
  if (exported < Math.min(before, after) || exported > Math.max(before, after)) {
    throw new Error(`${db.name}: the export has ${exported} rows of ${db.count}; the database has ${after}.`);
  }

  const file = `${base}.sql.gz`;
  const gzFile = join(BACKUPS, file);
  const gz = gzipSync(sql, { level: 9 });
  writeFileSync(gzFile, gz);
  rmSync(sqlFile);
  const record = { key: keyFor(db.name, file), sha256: sha256(gz), bytes: gz.length, at: new Date().toISOString(), rows: rowsByTable };

  if (upload) {
    wrangler(['r2', 'object', 'put', `${BUCKET}/${record.key}`, '--file', gzFile, '--remote', '--content-type', 'application/gzip']);
    // Read it back: a backup that was never checked isn't one.
    const check = join(BACKUPS, `.check-${file}`);
    wrangler(['r2', 'object', 'get', `${BUCKET}/${record.key}`, '--file', check, '--remote']);
    const same = sha256(readFileSync(check)) === record.sha256;
    rmSync(check);
    if (!same) throw new Error(`${db.name}: what R2 gave back differs from what was uploaded.`);

    const pointer = join(BACKUPS, `.latest-${db.name}.json`);
    writeFileSync(pointer, JSON.stringify(record, null, 2) + '\n');
    wrangler(['r2', 'object', 'put', `${BUCKET}/${keyFor(db.name, 'latest.json')}`, '--file', pointer, '--remote', '--content-type', 'application/json']);
    rmSync(pointer);
  }

  // Keep the newest few on this machine.
  const mine = readdirSync(BACKUPS).filter((f) => f.startsWith(`${db.name}-2`) && f.endsWith('.sql.gz')).sort();
  for (const old of mine.slice(0, -KEEP_LOCAL)) rmSync(join(BACKUPS, old));

  console.log(
    `${db.name}: ${tables} tables, ${exported} ${db.count}, ${size(statSync(gzFile).size)}, loads back cleanly, ${seconds(started)}\n` +
      `  ${upload ? `r2://${BUCKET}/${record.key}` : gzFile}`,
  );
  return { ...record, file: gzFile };
}

const STALE_HOURS = 36;

/** The newest backup of a database in R2, from its latest.json. */
export function latest(db) {
  mkdirSync(BACKUPS, { recursive: true });
  const pointer = join(BACKUPS, `.latest-${db.name}.json`);
  wrangler(['r2', 'object', 'get', `${BUCKET}/${keyFor(db.name, 'latest.json')}`, '--file', pointer, '--remote']);
  const record = JSON.parse(readFileSync(pointer, 'utf8'));
  rmSync(pointer);
  return record;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
  const chosen = DATABASES.filter((db) => !only || db.name === only);
  if (!chosen.length) fail(`No database called ${only}. There are: ${DATABASES.map((d) => d.name).join(', ')}.`);
  let failed = false;
  if (args.includes('--latest')) {
    for (const db of chosen) {
      try {
        const record = latest(db);
        const hours = (Date.now() - Date.parse(record.at)) / 3_600_000;
        const stale = hours > STALE_HOURS;
        failed ||= stale;
        const age = hours < 1 ? `${Math.round(hours * 60)} minutes` : `${hours.toFixed(1)} hours`;
        console.log(`${db.name}: ${age} old${stale ? ' — TOO OLD' : ''}, ${record.rows[db.count]} ${db.count}, ${size(record.bytes)}\n  r2://${BUCKET}/${record.key}`);
      } catch (error) {
        failed = true;
        console.error(`${db.name}: no backup found in R2.\n${error.message}\n`);
      }
    }
    process.exit(failed ? 1 : 0);
  }
  for (const db of chosen) {
    try {
      backup(db, { upload: !args.includes('--local-only') });
    } catch (error) {
      failed = true;
      console.error(`\n${db.name}: backup failed.\n${error.message}\n`);
    }
  }
  if (failed) process.exit(1);
}
