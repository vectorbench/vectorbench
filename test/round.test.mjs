// Rounds (worker/round.js): after the drawings are replaced, the votes on the
// new ones take over the totals, but only once there are enough of them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { RECOUNT, ROUND_VOTES, ROUND_VOTES_PER_MODEL, advanceRound } from '../worker/round.js';

const MODELS = ['alpha', 'bravo', 'charlie'];

function arena() {
  const DB = openLocalD1();
  const at = '2026-11-01T00:00:00.000Z';
  const insert = (sql, ...values) => DB.sqlite.prepare(sql).run(...values);
  insert(`INSERT INTO prompts (id, text, created_at) VALUES ('fox', 'A fox', ?)`, at);
  for (const id of MODELS) {
    insert(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, 'Lab', ?)`, id, id, at);
    insert(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES (?, 'fox', ?, '<svg/>', ?, 'live', 'house', ?)`, `fox-${id}`, id, `h-${id}`, at);
  }
  let n = 0;
  /** `count` votes at `when`, cycling through the pairings; `left` wins each. */
  const votes = (count, when) => {
    for (let i = 0; i < count; i++) {
      const [l, r] = [MODELS[i % 3], MODELS[(i + 1) % 3]];
      insert(
        `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, think_ms, counted, created_at)
         VALUES (?, 'fox', ?, ?, ?, ?, 'left', 'v', 'ip', 4000, 1, ?)`,
        `m${++n}`, `fox-${l}`, `fox-${r}`, l, r, when,
      );
    }
  };
  const total = () => Number(DB.sqlite.prepare(`SELECT value FROM meta WHERE key = 'votes_total'`).get().value);
  const meta = (key) => DB.sqlite.prepare(`SELECT value FROM meta WHERE key = ?`).get(key)?.value;
  const recount = () => DB.sqlite.exec(RECOUNT.join('\n'));
  return { env: { DB }, DB, votes, total, meta, recount };
}

test('a round waits for enough votes, then only its votes count, and a recount keeps to it', async () => {
  const { env, DB, votes, total, meta, recount } = arena();
  votes(300, '2026-11-10T00:00:00.000Z');
  recount();
  assert.equal(total(), 300);

  // Nothing waiting: nothing happens.
  assert.equal(await advanceRound(env), null);

  const since = '2026-11-17T00:00:00.000Z';
  DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('round_pending', ?)`).run(since);
  votes(ROUND_VOTES - 3, '2026-11-17T01:00:00.000Z');
  const short = await advanceRound(env);
  assert.equal(short.switched, false);
  assert.equal(short.votes, ROUND_VOTES - 3);
  assert.equal(meta('round_from'), undefined);
  recount();
  assert.equal(total(), 300 + ROUND_VOTES - 3, 'until it switches, every vote still counts');

  votes(3, '2026-11-17T02:00:00.000Z');
  const done = await advanceRound(env);
  assert.equal(done.switched, true);
  assert.ok(done.fewest >= ROUND_VOTES_PER_MODEL);
  assert.equal(meta('round_from'), since);
  assert.equal(meta('round_pending'), undefined);
  assert.equal(total(), ROUND_VOTES, 'only the new round is added up');
  assert.equal(meta('ratings_votes'), undefined, 'and the ratings are refitted');
  const pairs = DB.sqlite.prepare(`SELECT SUM(wins_a + wins_b + ties) AS n FROM pair_counts`).get().n;
  assert.equal(pairs, ROUND_VOTES);

  // A later recount (after a void, say) keeps to the round; old votes stay on record.
  recount();
  assert.equal(total(), ROUND_VOTES);
  assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM votes`).get().n, 300 + ROUND_VOTES);
});

test('a model with too few votes in the round holds the switch back', async () => {
  const { env, DB, votes } = arena();
  DB.sqlite.prepare(`INSERT INTO models (id, name, provider, created_at) VALUES ('delta', 'delta', 'Lab', ?)`).run('2026-11-01T00:00:00.000Z');
  DB.sqlite
    .prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES ('fox-delta', 'fox', 'delta', '<svg/>', 'h-delta', 'live', 'house', ?)`)
    .run('2026-11-01T00:00:00.000Z');
  DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('round_pending', '2026-11-17T00:00:00.000Z')`).run();
  votes(ROUND_VOTES + 50, '2026-11-17T01:00:00.000Z'); // none of them for delta
  const progress = await advanceRound(env);
  assert.equal(progress.switched, false);
  assert.equal(progress.fewest, 0);
  assert.equal(progress.models, 4);
});
