// Leaderboard ratings: a Bradley-Terry model fitted by maximum likelihood,
// reported on the Elo scale. This is the method LM Arena moved to from online
// Elo: the result does not depend on the order votes arrived in, and every
// vote counts equally.
//
//   P(i beats j) = 1 / (1 + BASE ^ ((R_j - R_i) / SCALE))
//
// A tie (including "both are bad") counts as half a win for each side.
// Confidence intervals come from bootstrapping the votes; a model's rank is
// one more than the number of models that are confidently better than it
// (their lower bound clears its upper bound).
//
// Pure functions, no Worker APIs: the same file runs under `node --test`.

export const SCALE = 400;
export const BASE = 10;
export const INIT_RATING = 1000;
// 1,000 since November 2026: with 100, each end of a 95% interval rested on
// two or three resamples, and moved by a median 9 rating points from one
// refit to the next with no new information.
export const BOOTSTRAP_ROUNDS = 1000;
// Each model plays one imaginary tied game against an average model. Without
// it a model that has only won (or only lost) has no finite rating, and two
// groups of models that never met could not be compared. One game is washed
// out after a few dozen real votes.
export const PRIOR_GAMES = 1;
// Below this many votes a model is listed with a rating but no rank.
export const MIN_VOTES_TO_RANK = 50;

const LN_BASE = Math.log(BASE);

/**
 * @typedef {{ a: string, b: string, winsA: number, winsB: number, ties: number }} Pair
 *   Vote counts for one unordered pair of models.
 */

/** Small seeded generator so bootstraps are reproducible. */
export function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(mean, random) {
  if (mean <= 0) return 0;
  if (mean > 40) {
    // Normal approximation, good to well under a vote at this size.
    const u = Math.max(random(), 1e-12);
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
    return Math.max(0, Math.round(mean + Math.sqrt(mean) * z));
  }
  const limit = Math.exp(-mean);
  let k = 0;
  let p = random();
  while (p > limit) {
    k += 1;
    p *= random();
  }
  return k;
}

/** Folds pairs into dense matrices: wins[i][j] counts i over j, ties halved. */
function tally(ids, pairs) {
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const wins = Array.from({ length: n }, () => new Float64Array(n));
  for (const pair of pairs) {
    const i = index.get(pair.a);
    const j = index.get(pair.b);
    if (i === undefined || j === undefined || i === j) continue;
    wins[i][j] += pair.winsA + pair.ties / 2;
    wins[j][i] += pair.winsB + pair.ties / 2;
  }
  return wins;
}

/**
 * Bradley-Terry strengths at the maximum-likelihood point, the same one the
 * logistic regression LM Arena runs climbs to, found by Newton's method.
 * (Until November 2026 this was the MM algorithm, Hunter 2004: the same
 * point, but some 500 sweeps to get there where Newton takes a handful, which
 * is what lets the bootstrap afford BOOTSTRAP_ROUNDS.) The log-likelihood
 * with its prior games is strictly concave, so there is one maximum and every
 * step climbs towards it; a step is held to one unit of log strength (some
 * 576 rating points) so a lopsided record can't overshoot on the way.
 * Returns natural-log strengths, mean zero.
 */
function fit(wins, { start, tolerance = 1e-10, maxIterations = 100 } = {}) {
  const n = wins.length;
  const theta = Float64Array.from({ length: n }, (_, i) => (start ? start[i] : 0));
  const gradient = new Float64Array(n);
  // The negative of the log-likelihood's Hessian: positive definite.
  const curvature = Array.from({ length: n }, () => new Float64Array(n));

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    for (let i = 0; i < n; i++) {
      // The prior: PRIOR_GAMES tied games against a model of log strength 0.
      const p = 1 / (1 + Math.exp(-theta[i]));
      gradient[i] = PRIOR_GAMES * (0.5 - p);
      curvature[i].fill(0);
      curvature[i][i] = PRIOR_GAMES * p * (1 - p);
    }
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const games = wins[i][j] + wins[j][i];
        if (!games) continue;
        const p = 1 / (1 + Math.exp(theta[j] - theta[i]));
        gradient[i] += wins[i][j] - games * p;
        gradient[j] += wins[j][i] - games * (1 - p);
        const w = games * p * (1 - p);
        curvature[i][i] += w;
        curvature[j][j] += w;
        curvature[i][j] -= w;
        curvature[j][i] -= w;
      }
    }
    const step = solve(curvature, gradient);
    const size = Math.max(0, ...step.map(Math.abs));
    const scale = size > 1 ? 1 / size : 1;
    for (let i = 0; i < n; i++) theta[i] += step[i] * scale;
    if (size < tolerance) break;
  }

  const mean = theta.reduce((sum, v) => sum + v, 0) / (n || 1);
  return Array.from(theta, (v) => v - mean);
}

/** Solves A x = b for a symmetric positive definite A, by Cholesky. */
function solve(a, b) {
  const n = b.length;
  const l = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i][j];
      for (let k = 0; k < j; k++) sum -= l[i][k] * l[j][k];
      l[i][j] = i === j ? Math.sqrt(sum) : sum / l[j][j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= l[i][k] * y[k];
    y[i] = sum / l[i][i];
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) sum -= l[k][i] * x[k];
    x[i] = sum / l[i][i];
  }
  return x;
}

const toRating = (logStrength) => INIT_RATING + (SCALE * logStrength) / LN_BASE;

function quantile(sorted, q) {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/**
 * @param {string[]} ids every model to rate, including ones with no votes yet
 * @param {Pair[]} pairs
 * @param {{ rounds?: number, seed?: number, minVotes?: number }} [options]
 *   minVotes: models with fewer votes are left unranked (rank 0) and don't
 *   push anyone else down the table.
 * @returns {{ id: string, rating: number, low: number, high: number, rank: number,
 *   votes: number, wins: number, losses: number, ties: number }[]} best first
 */
export function rate(ids, pairs, { rounds = BOOTSTRAP_ROUNDS, seed = 1, minVotes = 0 } = {}) {
  const n = ids.length;
  if (!n) return [];
  const index = new Map(ids.map((id, i) => [id, i]));
  const known = pairs.filter((p) => index.has(p.a) && index.has(p.b) && p.a !== p.b);

  const point = fit(tally(ids, known));

  // Poisson bootstrap: resampling N votes with replacement is, cell by cell,
  // a Poisson draw around each observed count.
  const random = mulberry32(seed);
  const samples = Array.from({ length: n }, () => new Float64Array(rounds));
  for (let round = 0; round < rounds; round++) {
    const resampled = known.map((p) => ({
      a: p.a,
      b: p.b,
      winsA: poisson(p.winsA, random),
      winsB: poisson(p.winsB, random),
      ties: poisson(p.ties, random),
    }));
    const logs = fit(tally(ids, resampled), { start: point, tolerance: 1e-8 });
    for (let i = 0; i < n; i++) samples[i][round] = toRating(logs[i]);
  }

  const rows = ids.map((id, i) => {
    const sorted = Array.from(samples[i]).sort((x, y) => x - y);
    const rating = toRating(point[i]);
    return {
      id,
      rating,
      // The interval always contains the point estimate.
      low: rounds ? Math.min(quantile(sorted, 0.025), rating) : rating,
      high: rounds ? Math.max(quantile(sorted, 0.975), rating) : rating,
      rank: 0,
      votes: 0,
      wins: 0,
      losses: 0,
      ties: 0,
    };
  });

  for (const p of known) {
    const a = rows[index.get(p.a)];
    const b = rows[index.get(p.b)];
    const total = p.winsA + p.winsB + p.ties;
    a.votes += total;
    b.votes += total;
    a.wins += p.winsA;
    a.losses += p.winsB;
    b.wins += p.winsB;
    b.losses += p.winsA;
    a.ties += p.ties;
    b.ties += p.ties;
  }

  const ranked = rows.filter((row) => row.votes >= minVotes);
  for (const row of ranked) {
    row.rank = 1 + ranked.filter((other) => other !== row && other.low > row.high).length;
  }

  return rows.sort((x, y) => y.rating - x.rating);
}

/** The model's chance of beating an opponent, from two ratings. */
export function winProbability(rating, opponent) {
  return 1 / (1 + BASE ** ((opponent - rating) / SCALE));
}
