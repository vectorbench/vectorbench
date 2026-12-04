// Writes the open vote dataset we publish monthly on Hugging Face: every
// counted blind vote that is old enough and touches only public drawings,
// with the people taken out.
//
//   npm run export:votes                       the local database, to export/votes/<cutoff date>/
//   npm run export:votes -- --remote           the live database (read only)
//   npm run export:votes -- --lag-days 45      only votes at least 45 days old
//   npm run export:votes -- --out some/dir     somewhere else
//   npm run export:votes -- --env staging      with --remote, the staging database
//
// Votes younger than --lag-days are held back (30 by default, and never
// fewer unless --allow-short-lag is given), so a vote can't be tied to what
// someone was doing at the time. --now <ISO time> sets the clock, for tests.
//
// Left out, with the count of each in manifest.json:
//   not_counted   counted = 0: voided, or after a recount
//   not_public    a drawing that is not 'live' or 'retired' today: a
//                 rejected or pending entry is caught here.
//   too_recent    newer than the lag (the query never fetches these)
//
// In the output there is no network hash, no matchup id and no timestamp. A
// voter is a 12 character id made with a random salt that exists only while
// the script runs, so two exports can't be joined on it.

import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { criteria } from '../bench.config.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

export const MIN_LAG_DAYS = 30;
export const DEFAULT_LAG_DAYS = 30;
export const THINK_CAP_MS = 120000;
const PAGE = 5000;
const PUBLIC = new Set(['live', 'retired']);
const DAY_MS = 86400000;

const day = (iso) => new Date(iso).toISOString().slice(0, 10);

/** think_ms to the nearest 100, at most two minutes. */
export const thinkTime = (ms) => Math.min(Math.round(Number(ms) / 100) * 100, THINK_CAP_MS);

/** The voter's id in this export: HMAC-SHA-256(salt, voter_id), 12 hex characters. */
export const voterId = (salt, voter) => createHmac('sha256', salt).update(String(voter)).digest('hex').slice(0, 12);

const csvCell = (value) => (/[",\n\r]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));

export const COLUMNS = ['day', 'voter', 'prompt', 'left_entry', 'right_entry', 'left_model', 'right_model', 'outcome'];

// A vote's judgments by criterion (bench.config.mjs `criteria`): one CSV column each, `on_<id>`.
const CRITERIA = criteria.map((c) => c.id);
const CSV_COLUMNS = [...COLUMNS, 'think_ms', ...CRITERIA.map((id) => `on_${id}`)];
const JUDGED = new Set(['left', 'right', 'tie']);

/** What a vote row carries of its judgments (`row.criteria`: { id: outcome }), known criteria and answers only. */
function judgments(row) {
  const kept = {};
  for (const id of CRITERIA) if (JUDGED.has(row.criteria?.[id])) kept[id] = row.criteria[id];
  return kept;
}

/**
 * Votes in, dataset out. `rows` are votes as read from the database, with
 * the status of each drawing (`left_status`, `right_status`; null when the
 * entry is gone). Nothing here reads the database or the clock, so a test
 * can hand it a salt and an rng.
 */
export function shapeVotes({ rows, models = [], prompts = [], now, lagDays = DEFAULT_LAG_DAYS, salt, rng = () => randomInt(2 ** 32) / 2 ** 32, allowShortLag = false }) {
  if (!(lagDays >= MIN_LAG_DAYS) && !allowShortLag) throw new Error(`The lag is at least ${MIN_LAG_DAYS} days. Pass --allow-short-lag to go below it.`);
  if (!(lagDays >= 0)) throw new Error('--lag-days must be a number of days.');
  if (!salt || salt.length < 16) throw new Error('A salt is needed.');
  const cutoff = new Date(new Date(now).getTime() - lagDays * DAY_MS);
  if (Number.isNaN(cutoff.getTime())) throw new Error('--now is not a time.');

  const leftOut = { not_counted: 0, not_public: 0, too_recent: 0 };
  const kept = [];
  for (const row of rows) {
    if (new Date(row.created_at).getTime() > cutoff.getTime()) leftOut.too_recent++;
    else if (row.counted !== 1 && row.counted !== true) leftOut.not_counted++;
    else if (!PUBLIC.has(row.left_status) || !PUBLIC.has(row.right_status)) leftOut.not_public++;
    else kept.push(row);
  }

  // Shuffle first, then a stable sort by day: the order within a day says nothing about when.
  for (let i = kept.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [kept[i], kept[j]] = [kept[j], kept[i]];
  }
  const votes = kept
    .map((row) => ({
      day: day(row.created_at),
      voter: voterId(salt, row.voter_id),
      prompt: row.prompt_id,
      left_entry: row.left_entry,
      right_entry: row.right_entry,
      left_model: row.left_model,
      right_model: row.right_model,
      outcome: row.outcome,
      think_ms: thinkTime(row.think_ms),
      criteria: judgments(row),
    }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  const usedModels = new Set(votes.flatMap((v) => [v.left_model, v.right_model]));
  const usedPrompts = new Set(votes.map((v) => v.prompt));
  const manifest = {
    dataset: 'VectorBench votes',
    cutoff: day(cutoff.toISOString()),
    lag_days: lagDays,
    counts: {
      exported: votes.length,
      left_out: { ...leftOut, total: leftOut.not_counted + leftOut.not_public + leftOut.too_recent },
      voters: new Set(votes.map((v) => v.voter)).size,
      judged: votes.filter((v) => Object.keys(v.criteria).length).length,
    },
    first_day: votes[0]?.day ?? null,
    last_day: votes.at(-1)?.day ?? null,
  };
  return {
    votes,
    models: models.filter((m) => usedModels.has(m.id)).map((m) => ({ id: m.id, name: m.name, provider: m.provider ?? null })),
    prompts: prompts.filter((p) => usedPrompts.has(p.id)).map((p) => ({ id: p.id, text: p.text })),
    manifest,
  };
}

const csvValue = (vote, column) => (column.startsWith('on_') ? vote.criteria[column.slice(3)] ?? '' : vote[column]);
export const toCsv = (votes) => [CSV_COLUMNS.join(','), ...votes.map((v) => CSV_COLUMNS.map((c) => csvCell(csvValue(v, c))).join(','))].join('\n') + '\n';
export const toJsonl = (votes) => votes.map((v) => JSON.stringify(v)).join('\n') + (votes.length ? '\n' : '');

/** The Hugging Face dataset card. */
export function readme(manifest) {
  const { exported, voters } = manifest.counts;
  return `---
license: cc-by-4.0
pretty_name: VectorBench votes
task_categories:
  - text-to-image
tags:
  - svg
  - pairwise-comparison
  - human-preferences
size_categories:
  - ${exported < 1000 ? 'n<1K' : exported < 10000 ? '1K<n<10K' : exported < 100000 ? '10K<n<100K' : '100K<n<1M'}
---

# VectorBench votes

Votes from VectorBench (https://vectorbench.ai), a benchmark where people
pick the better of two SVGs generated by AI models for the same prompt.

This export holds ${exported} votes from ${voters} voters${manifest.first_day ? `, from ${manifest.first_day} to ${manifest.last_day}` : ''}.
It only has votes made on or before ${manifest.cutoff}.

## Files

- \`votes.csv\` and \`votes.jsonl\`: the same votes in two formats.
- \`models.json\`: id, name and provider of each model in the votes.
- \`prompts.json\`: id and text of each prompt in the votes.
- \`manifest.json\`: the cutoff date, the lag, and how many votes were exported and left out.

## Columns

- \`day\`: the UTC date of the vote, YYYY-MM-DD.
- \`voter\`: a 12 character id for the person who voted. It is only the same person within this export.
- \`prompt\`: the prompt id, as in \`prompts.json\`.
- \`left_entry\`, \`right_entry\`: the ids of the two drawings. Our own drawings are in https://huggingface.co/datasets/vectorbench/drawings under the same id (\`entry_id\`); drawings by partners or from posts on X are not.
- \`left_model\`, \`right_model\`: the model id behind each drawing, as in \`models.json\`.
- \`outcome\`: \`left\` or \`right\` for the drawing that won, \`tie\` if both were as good, \`both_bad\` if neither was good.
- \`think_ms\`: how long the voter looked before voting, in milliseconds, rounded to the nearest 100 and capped at 120000. Only in the CSV and JSONL.
- \`criteria\` (JSONL) or the \`on_…\` columns (CSV): which drawing the voter called better on single criteria, where they said. It is optional, so most votes have none. Each is \`left\`, \`right\` or \`tie\`; an empty cell means the voter didn't say.

## The criteria

A voter can also say which drawing is better on each of these, before or after voting. These answers never change the vote or the ratings.

${criteria.map((c) => `- \`${c.id}\`: ${c.name}. ${c.hint}${c.when === 'animated' ? ' Only asked when at least one of the two drawings is animated.' : ''}`).join('\n')}

Rows are sorted by day. Within a day the order is random.

## How votes are collected

Each voter sees one prompt and two drawings, side by side, in random order.
They do not see which model made which. They choose the left drawing, the
right drawing, a tie, or that both are bad. The method is described at
https://vectorbench.ai/method.

## What was removed

- Votes that were voided or left out of the ratings (counted = 0).
- Votes on a drawing that is not public: pending, rejected, or held private.
- Network addresses and anything derived from them.
- The ids of the matchups the votes belong to.
- The time of day. Only the date is kept.
- The voter's own id. It is replaced with a new id made with a random salt that is thrown away after the export. A person gets a different id in every export, so exports can't be joined.

## The lag

A vote is published at least ${manifest.lag_days} days after it was cast. This export is cut at ${manifest.cutoff}.

## Use

The votes are pairwise comparisons, so they fit a Bradley-Terry model, which is how VectorBench rates models. Treat \`tie\` as half a win for each side. \`both_bad\` can be treated the same way or dropped.

## Cite

VectorBench, https://vectorbench.ai. Votes dataset, cutoff ${manifest.cutoff}. License CC BY 4.0.
`;
}

/** Writes every file of one export into `dir`. */
export function writeDataset(dir, { votes, models, prompts, manifest }) {
  mkdirSync(dir, { recursive: true });
  const json = (value) => JSON.stringify(value, null, 2) + '\n';
  writeFileSync(join(dir, 'votes.csv'), toCsv(votes));
  writeFileSync(join(dir, 'votes.jsonl'), toJsonl(votes));
  writeFileSync(join(dir, 'models.json'), json(models));
  writeFileSync(join(dir, 'prompts.json'), json(prompts));
  writeFileSync(join(dir, 'manifest.json'), json(manifest));
  writeFileSync(join(dir, 'README.md'), readme(manifest));
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--remote') flags.remote = true;
    else if (argv[i] === '--allow-short-lag') flags['allow-short-lag'] = true;
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else throw new Error(`Unexpected argument ${argv[i]}.`);
  }
  return flags;
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  const fail = (message) => {
    console.error(message);
    process.exit(1);
  };
  if (flags.env && flags.env !== 'staging') fail(`There is no ${flags.env} environment. Use --env staging.`);
  const where = flags.remote ? '--remote' : '--local';
  const envArgs = flags.env ? ['--env', flags.env] : [];
  const lagDays = flags['lag-days'] === undefined ? DEFAULT_LAG_DAYS : Number(flags['lag-days']);
  const now = flags.now ?? new Date().toISOString();

  // Same call as scripts/arena.mjs, read only.
  const query = (sql) => {
    let out;
    try {
      out = execFileSync('wrangler', ['d1', 'execute', 'DB', where, ...envArgs, '--json', '--command', sql], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (error) {
      fail(`Wrangler failed:\n${error.stderr || error.stdout || error.message}`);
    }
    const rows = JSON.parse(out.slice(out.indexOf('[')))[0].results;
    // Wrangler prints a local database's NULLs as the string "null".
    if (!flags.remote) for (const row of rows) for (const key in row) if (row[key] === 'null') row[key] = null;
    return rows;
  };

  const cutoff = new Date(new Date(now).getTime() - lagDays * DAY_MS);
  if (Number.isNaN(cutoff.getTime())) fail('--now is not a time.');
  // Fail on a short lag before touching the database.
  try {
    shapeVotes({ rows: [], now, lagDays, salt: 'x'.repeat(16), allowShortLag: Boolean(flags['allow-short-lag']) });
  } catch (error) {
    fail(error.message);
  }

  // Pages by (created_at, rowid), so no page depends on how big the table has grown.
  const rows = [];
  let after = { at: '', rid: 0 };
  for (;;) {
    const page = query(
      `SELECT v.rowid AS rid, v.matchup_id, v.created_at, v.voter_id, v.prompt_id, v.left_entry, v.right_entry, v.left_model, v.right_model,
              v.outcome, v.think_ms, v.counted, le.status AS left_status, re.status AS right_status
       FROM votes v
       LEFT JOIN entries le ON le.id = v.left_entry
       LEFT JOIN entries re ON re.id = v.right_entry
       WHERE v.created_at <= '${cutoff.toISOString().replace(/'/g, '')}' AND (v.created_at, v.rowid) > ('${after.at}', ${Number(after.rid)})
       ORDER BY v.created_at, v.rowid LIMIT ${PAGE}`,
    );
    // Each page's judgments by criterion, joined on here: the matchup id goes no further.
    const judged = new Map();
    for (const j of page.length
      ? query(
          `SELECT c.matchup_id, c.criterion, c.outcome FROM criteria_votes c JOIN votes v ON v.matchup_id = c.matchup_id
           WHERE v.created_at >= '${String(page[0].created_at).replace(/'/g, '')}' AND v.created_at <= '${String(page.at(-1).created_at).replace(/'/g, '')}'`,
        )
      : []) {
      if (!judged.has(j.matchup_id)) judged.set(j.matchup_id, {});
      judged.get(j.matchup_id)[j.criterion] = j.outcome;
    }
    for (const row of page) row.criteria = judged.get(row.matchup_id) ?? {};
    rows.push(...page);
    if (page.length < PAGE) break;
    const last = page.at(-1);
    after = { at: String(last.created_at).replace(/'/g, ''), rid: last.rid };
  }

  const result = shapeVotes({
    rows,
    models: query('SELECT id, name, provider FROM models'),
    prompts: query('SELECT id, text FROM prompts'),
    now,
    lagDays,
    salt: randomBytes(32).toString('hex'),
    allowShortLag: Boolean(flags['allow-short-lag']),
  });
  const dir = resolve(ROOT, flags.out ?? join('export/votes', result.manifest.cutoff));
  writeDataset(dir, result);
  const { exported, left_out: out } = result.manifest.counts;
  console.log(`Wrote ${exported} votes from ${result.manifest.counts.voters} voters to ${dir}`);
  console.log(`Left out: ${out.not_counted} not counted, ${out.not_public} on a drawing that is not public.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
