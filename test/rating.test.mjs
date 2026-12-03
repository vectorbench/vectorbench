import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mulberry32, rate, winProbability } from '../worker/rating.js';

/** Plays `games` votes per pair between models with known true ratings. */
function simulate(truth, games, seed = 7, tieRate = 0.1) {
  const random = mulberry32(seed);
  const ids = Object.keys(truth);
  const pairs = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const pair = { a: ids[i], b: ids[j], winsA: 0, winsB: 0, ties: 0 };
      const p = winProbability(truth[ids[i]], truth[ids[j]]);
      for (let g = 0; g < games; g++) {
        if (random() < tieRate) pair.ties += 1;
        else if (random() < p) pair.winsA += 1;
        else pair.winsB += 1;
      }
      pairs.push(pair);
    }
  }
  return { ids, pairs };
}

test('recovers known ratings from simulated votes', () => {
  const truth = { a: 1150, b: 1060, c: 1000, d: 940, e: 850 };
  const { ids, pairs } = simulate(truth, 1500);
  const rows = rate(ids, pairs);

  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c', 'd', 'e']);
  for (const row of rows) {
    // Ties pull every rating toward the middle a little, so allow for that.
    assert.ok(Math.abs(row.rating - truth[row.id]) < 25, `${row.id}: ${row.rating} vs ${truth[row.id]}`);
    assert.ok(row.low <= row.rating && row.rating <= row.high);
    assert.ok(row.high - row.low < 40, `${row.id} interval ${row.high - row.low}`);
  }
  const mean = rows.reduce((sum, r) => sum + r.rating, 0) / rows.length;
  assert.ok(Math.abs(mean - 1000) < 1e-6);
});

test('a two-model record matches the closed form', () => {
  // 75 wins to 25 is odds of 3:1, which is 400 * log10(3) = 190.8 points.
  const [first, second] = rate(['x', 'y'], [{ a: 'x', b: 'y', winsA: 7500, winsB: 2500, ties: 0 }], { rounds: 0 });
  assert.ok(Math.abs(first.rating - second.rating - 400 * Math.log10(3)) < 0.5);
});

test('a tie counts as half a win each', () => {
  const tied = rate(['x', 'y'], [{ a: 'x', b: 'y', winsA: 0, winsB: 0, ties: 200 }], { rounds: 0 });
  assert.ok(Math.abs(tied[0].rating - tied[1].rating) < 1e-6);
  const split = rate(['x', 'y'], [{ a: 'x', b: 'y', winsA: 60, winsB: 20, ties: 40 }], { rounds: 0 });
  const plain = rate(['x', 'y'], [{ a: 'x', b: 'y', winsA: 80, winsB: 40, ties: 0 }], { rounds: 0 });
  assert.ok(Math.abs(split[0].rating - plain[0].rating) < 1e-6);
});

test('models below the vote minimum are rated but not ranked', () => {
  const { ids, pairs } = simulate({ a: 1100, b: 900 }, 400);
  const rows = rate([...ids, 'new'], pairs, { minVotes: 50 });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.new.votes, 0);
  assert.equal(byId.new.rank, 0);
  assert.ok(Number.isFinite(byId.new.rating));
  assert.equal(byId.a.rank, 1);
  assert.equal(byId.b.rank, 2);
});

test('an unbeaten model still gets a finite rating', () => {
  const rows = rate(['x', 'y'], [{ a: 'x', b: 'y', winsA: 30, winsB: 0, ties: 0 }]);
  assert.ok(rows.every((r) => Number.isFinite(r.rating) && Number.isFinite(r.low) && Number.isFinite(r.high)));
  assert.equal(rows[0].id, 'x');
});

test('rank counts only models that are confidently better', () => {
  // a and b are indistinguishable; c is clearly worse than both.
  const { ids, pairs } = simulate({ a: 1005, b: 1000, c: 800 }, 600, 3);
  const byId = Object.fromEntries(rate(ids, pairs).map((r) => [r.id, r]));
  assert.equal(byId.a.rank, 1);
  assert.equal(byId.b.rank, 1);
  assert.equal(byId.c.rank, 3);
});

test('the same seed gives the same intervals', () => {
  const { ids, pairs } = simulate({ a: 1100, b: 1000, c: 900 }, 200);
  assert.deepEqual(rate(ids, pairs, { seed: 42 }), rate(ids, pairs, { seed: 42 }));
});

test('forty models finish quickly', () => {
  const truth = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`m${i}`, 800 + i * 10]));
  const { ids, pairs } = simulate(truth, 60, 11);
  const started = performance.now();
  rate(ids, pairs);
  const elapsed = performance.now() - started;
  // The live board's refit, at 15 models, takes about 50ms.
  assert.ok(elapsed < 2000, `took ${elapsed.toFixed(0)}ms`);
  console.log(`  40 models, ${pairs.length} pairs: ${elapsed.toFixed(0)}ms`);
});

/** The MM algorithm (Hunter 2004) the fit used before November 2026, run to the end. */
function mm(ids, pairs) {
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const wins = Array.from({ length: n }, () => new Float64Array(n));
  for (const p of pairs) {
    wins[index.get(p.a)][index.get(p.b)] += p.winsA + p.ties / 2;
    wins[index.get(p.b)][index.get(p.a)] += p.winsB + p.ties / 2;
  }
  const strength = new Float64Array(n).fill(1);
  for (let iteration = 0; iteration < 200000; iteration++) {
    const next = strength.map((s, i) => {
      let won = 0.5;
      let denominator = 1 / (s + 1);
      for (let j = 0; j < n; j++) {
        const games = i === j ? 0 : wins[i][j] + wins[j][i];
        if (games) (won += wins[i][j]), (denominator += games / (s + strength[j]));
      }
      return won / denominator;
    });
    const moved = Math.max(...next.map((v, i) => Math.abs(Math.log(v / strength[i]))));
    strength.set(next);
    if (moved < 1e-13) break;
  }
  const logs = Array.from(strength, Math.log);
  const mean = logs.reduce((sum, v) => sum + v, 0) / n;
  return new Map(ids.map((id, i) => [id, 1000 + (400 * (logs[i] - mean)) / Math.log(10)]));
}

test('the fit lands where the MM algorithm it replaced did, lopsided records and strangers included', () => {
  // Like the live board: a model that loses nearly everything, one that has
  // played only one other, one that has played nobody, and one that has won
  // every game it played.
  const { ids, pairs } = simulate({ a: 1230, b: 1180, c: 1150, d: 1030, e: 980, f: 900, g: 490 }, 40, 5);
  pairs.push({ a: 'h', b: 'a', winsA: 3, winsB: 9, ties: 1 }, { a: 'k', b: 'g', winsA: 12, winsB: 0, ties: 0 });
  ids.push('h', 'j', 'k');
  const expected = mm(ids, pairs);
  for (const row of rate(ids, pairs, { rounds: 0 })) {
    assert.ok(Math.abs(row.rating - expected.get(row.id)) < 1e-6, `${row.id}: ${row.rating} vs ${expected.get(row.id)}`);
  }
});
