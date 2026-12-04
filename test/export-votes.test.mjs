// The open vote dataset (scripts/export-votes.mjs): who and what is left out,
// and that nothing identifying is in any file it writes.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { shapeVotes, thinkTime, toCsv, voterId, writeDataset } from '../scripts/export-votes.mjs';

const NOW = '2026-12-01T12:00:00.000Z';
const SALT = 'a'.repeat(64);
// A small seeded generator, so the shuffle is the same every time.
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let n = 0;
const vote = (extra = {}) => ({
  matchup_id: `matchup-secret-${++n}`,
  ip_hash: 'iphash-secret-0123456789abcdef',
  net_hash: 'nethash-secret',
  created_at: '2026-10-01T08:30:15.123Z',
  voter_id: 'voter-secret-1',
  prompt_id: 'octopus-tea',
  left_entry: `e-left-${n}`,
  right_entry: `e-right-${n}`,
  left_model: 'vela-1',
  right_model: 'nova-2',
  outcome: 'left',
  think_ms: 4321,
  counted: 1,
  left_status: 'live',
  right_status: 'retired',
  ...extra,
});

const MODELS = [
  { id: 'vela-1', name: 'Vela 1', provider: 'Vela' },
  { id: 'nova-2', name: 'Nova 2', provider: 'Nova' },
  { id: 'unused', name: 'Unused', provider: 'X' },
];
const PROMPTS = [
  { id: 'octopus-tea', text: 'An octopus pouring tea' },
  { id: 'unused-prompt', text: 'Never voted on' },
];
const shape = (rows, extra = {}) => shapeVotes({ rows, models: MODELS, prompts: PROMPTS, now: NOW, salt: SALT, rng: seeded(1), ...extra });

test('a vote is exported once it is at least the lag old, and not before', () => {
  const cutoff = '2026-11-01T12:00:00.000Z';
  const result = shape([
    vote({ created_at: cutoff }),
    vote({ created_at: '2026-11-01T12:00:00.001Z' }),
    vote({ created_at: '2026-10-31T23:59:59.000Z' }),
  ]);
  assert.equal(result.votes.length, 2);
  assert.equal(result.manifest.counts.left_out.too_recent, 1);
  assert.equal(result.manifest.cutoff, '2026-11-01');
  assert.equal(result.manifest.lag_days, 30);
});

test('a lag under 30 days is refused unless it is asked for', () => {
  assert.throws(() => shape([], { lagDays: 29 }), /at least 30 days/);
  assert.throws(() => shape([], { lagDays: Number.NaN }), /at least 30 days/);
  assert.equal(shape([], { lagDays: 7, allowShortLag: true }).manifest.lag_days, 7);
  assert.equal(shape([vote({ created_at: '2026-11-20T00:00:00Z' })], { lagDays: 45 }).votes.length, 0);
});

test('uncounted votes are dropped', () => {
  const result = shape([vote(), vote({ counted: 0 }), vote({ counted: 0 })]);
  assert.equal(result.votes.length, 1);
  assert.equal(result.manifest.counts.left_out.not_counted, 2);
});

test('a vote touching a pending, rejected or missing drawing is dropped', () => {
  const result = shape([
    vote(),
    vote({ left_status: 'rejected' }),
    vote({ right_status: 'pending' }),
    vote({ right_status: null }),
    vote({ left_status: 'retired', right_status: 'retired' }),
  ]);
  assert.equal(result.votes.length, 2);
  assert.equal(result.manifest.counts.left_out.not_public, 3);
});

test('the manifest counts add up', () => {
  const rows = [vote(), vote(), vote({ counted: 0 }), vote({ left_status: 'rejected' }), vote({ created_at: '2026-11-30T00:00:00Z' }), vote({ voter_id: 'other' })];
  const { manifest, votes } = shape(rows);
  const { exported, left_out: out } = manifest.counts;
  assert.equal(exported, votes.length);
  assert.equal(exported + out.total, rows.length);
  assert.equal(out.total, out.not_counted + out.not_public + out.too_recent);
  assert.equal(manifest.counts.voters, 2);
});

test('think time rounds to the nearest 100 and stops at two minutes', () => {
  assert.equal(thinkTime(4321), 4300);
  assert.equal(thinkTime(4350), 4400);
  assert.equal(thinkTime(49), 0);
  assert.equal(thinkTime(119999), 120000);
  assert.equal(thinkTime(900000), 120000);
  assert.equal(shape([vote({ think_ms: 500000 })]).votes[0].think_ms, 120000);
});

test('a voter has one id in a run and a different one in the next', () => {
  const rows = [vote(), vote(), vote({ voter_id: 'voter-secret-2' })];
  const a = shape(rows).votes.map((v) => v.voter);
  assert.match(a[0], /^[0-9a-f]{12}$/);
  assert.equal(new Set(a).size, 2);
  const b = shape(rows, { salt: 'b'.repeat(64) }).votes.map((v) => v.voter);
  assert.equal(new Set(b).size, 2);
  assert.ok(!a.some((id) => b.includes(id)));
  assert.equal(voterId(SALT, 'x'), voterId(SALT, 'x'));
  // With no salt given the script has to bring its own.
  assert.throws(() => shape(rows, { salt: undefined }), /salt/);
});

test('rows are sorted by day and shuffled within a day', () => {
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push(vote({ created_at: `2026-10-0${1 + (i % 3)}T0${i % 10}:00:00Z`, left_entry: `L${String(i).padStart(2, '0')}` }));
  const { votes } = shape(rows);
  const days = votes.map((v) => v.day);
  assert.deepEqual(days, [...days].sort());
  const first = votes.filter((v) => v.day === '2026-10-01').map((v) => v.left_entry);
  assert.notDeepEqual(first, [...first].sort());
  const again = shape(rows, { rng: seeded(2) }).votes.filter((v) => v.day === '2026-10-01').map((v) => v.left_entry);
  assert.notDeepEqual(first, again);
});

test('no file carries a network hash, a raw voter id, a matchup id or a timestamp', () => {
  const rows = [vote(), vote({ voter_id: 'voter-secret-2', outcome: 'both_bad' }), vote({ left_status: 'rejected' })];
  const dir = mkdtempSync(join(tmpdir(), 'vb-export-'));
  writeDataset(dir, shape(rows));
  const files = readdirSync(dir).sort();
  assert.deepEqual(files, ['README.md', 'manifest.json', 'models.json', 'prompts.json', 'votes.csv', 'votes.jsonl']);
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const secret of ['iphash-secret', 'nethash-secret', 'voter-secret', 'matchup-secret']) assert.ok(!text.includes(secret), `${file} has ${secret}`);
    for (const key of ['ip_hash', 'net_hash', 'voter_id', 'matchup_id', 'created_at']) assert.ok(!text.includes(key), `${file} has ${key}`);
    assert.ok(!/\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(text), `${file} has a timestamp`);
    assert.ok(!text.includes('08:30'), file);
    assert.ok(!text.includes('—'), `${file} has an em dash`);
  }
  const jsonl = readFileSync(join(dir, 'votes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(jsonl.length, 2);
  assert.deepEqual(Object.keys(jsonl[0]), ['day', 'voter', 'prompt', 'left_entry', 'right_entry', 'left_model', 'right_model', 'outcome', 'think_ms', 'criteria']);
  assert.equal(jsonl[0].day, '2026-10-01');
  const csv = readFileSync(join(dir, 'votes.csv'), 'utf8').trim().split('\n');
  assert.equal(csv[0], 'day,voter,prompt,left_entry,right_entry,left_model,right_model,outcome,think_ms,on_request,on_accuracy,on_composition,on_colour,on_light,on_detail,on_finish,on_motion');
  assert.equal(csv.length, 3);
});

test('models and prompts are only those in the exported votes, and the card is a dataset card', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vb-export-'));
  writeDataset(dir, shape([vote()]));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8')).map((m) => m.id), ['vela-1', 'nova-2']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'prompts.json'), 'utf8')), [{ id: 'octopus-tea', text: 'An octopus pouring tea' }]);
  const card = readFileSync(join(dir, 'README.md'), 'utf8');
  assert.match(card, /^---\nlicense: cc-by-4\.0\npretty_name: VectorBench votes\n/);
  assert.match(card, /https:\/\/vectorbench\.ai\/method/);
  assert.match(card, /Bradley-Terry/);
});

test('a vote carries its judgments by criterion, known criteria and answers only', () => {
  const { votes, manifest } = shape([vote({ criteria: { detail: 'left', colour: 'tie', sparkle: 'left', finish: 'both_bad' } }), vote()]);
  const judged = votes.find((v) => Object.keys(v.criteria).length);
  assert.deepEqual(judged.criteria, { colour: 'tie', detail: 'left' });
  assert.equal(manifest.counts.judged, 1);
  const [head, ...lines] = toCsv([judged]).trim().split('\n');
  const cells = Object.fromEntries(head.split(',').map((name, i) => [name, lines[0].split(',')[i]]));
  assert.equal(cells.on_detail, 'left');
  assert.equal(cells.on_colour, 'tie');
  assert.equal(cells.on_motion, '');
});
