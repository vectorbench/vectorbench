// Vote integrity: finds voters, addresses and networks whose votes look
// scripted, and writes the SQL that takes their votes out of the count.
// Nothing here touches a database or the network, so the tests can run it;
// scripts/arena.mjs does the reading and writing (`audit`, `void`, `unvoid`).

/* What counts as suspicious ------------------------------------------------ */

// Fast: nobody compares two drawings in a couple of seconds, forty times over.
export const FAST_MIN_VOTES = 20;
export const FAST_MEDIAN_MS = 2500;

// One-sided: a voter who picks one model nearly every time it is shown (or
// nearly never), when everyone else is split. The model has to have come up
// often enough for that to be more than luck.
export const SIDED_MIN_MATCHUPS = 12;
export const SIDED_SHARE = 0.85;
export const SIDED_TAIL = 0.001;
// How often everyone else picks the model, kept away from 0 and 1 so that a
// model with few other votes can't make an ordinary voter look impossible.
export const SIDED_RATE_MIN = 0.05;
export const SIDED_RATE_MAX = 0.95;

// Crowded: many voter IDs behind one address is one person clearing cookies,
// or an office. It is a reason to look, not proof.
export const CROWD_VOTERS = 6;

// Burst: more votes in an hour than the people behind one address, or one
// network, plausibly cast.
export const BURST_WINDOW_MS = 60 * 60 * 1000;
export const ADDRESS_BURST_VOTES = 100;
export const NETWORK_BURST_VOTES = 150;
export const NETWORK_VOTERS = 10;

/* Totals ------------------------------------------------------------------- */

// Rebuilds the running totals from the votes that count; shared with the
// Worker, which switches rounds (worker/round.js).
import { RECOUNT } from '../worker/round.js';

export { RECOUNT };

/* Findings ----------------------------------------------------------------- */

// Which signal to read first: the ones that point most plainly at someone
// pushing a model come before the ones that only say "busy".
const ORDER = ['one-sided', 'burst', 'fast', 'crowded'];

function groupBy(rows, column) {
  const groups = new Map();
  for (const row of rows) {
    const key = row[column];
    // Votes from before networks were recorded have no net_hash.
    if (key === null || key === undefined) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

const isCounted = (vote) => Number(vote.counted) === 1;
const countedIn = (rows) => rows.filter(isCounted).length;
const votersIn = (rows) => new Set(rows.map((r) => r.voter_id)).size;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The chance of `k` or more successes in `n` tries that each succeed with chance `p`. Exact. */
export function binomialTail(k, n, p) {
  if (k <= 0) return 1;
  // Term by term in logs, so thousands of votes neither overflow nor vanish.
  const step = Math.log(p / (1 - p));
  let term = n * Math.log(1 - p);
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    if (i >= k) sum += Math.exp(term);
    term += Math.log((n - i) / (i + 1)) + step;
  }
  return Math.min(sum, 1);
}

/** The most votes inside any one window, and when that window started. */
function busiest(rows) {
  const times = rows.map((r) => Date.parse(r.created_at)).sort((a, b) => a - b);
  let best = { count: 0, from: 0 };
  for (let start = 0, end = 0; end < times.length; end++) {
    while (times[end] - times[start] >= BURST_WINDOW_MS) start++;
    if (end - start + 1 > best.count) best = { count: end - start + 1, from: times[start] };
  }
  return best;
}

const hourFrom = (ms) => `the hour from ${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The side of the vote each model was on, and whether it was the one picked. */
const sides = (vote) => [
  [vote.left_model, vote.outcome === 'left'],
  [vote.right_model, vote.outcome === 'right'],
];

/**
 * What stands out in these votes, worst first. Each finding is
 * { kind, target: 'voter' | 'address' | 'network', key, votes, detail }, where
 * `votes` is how many of the target's votes still count: what voiding it
 * would take out. A target can appear once for each signal it trips.
 *
 * `options.names` maps a model's id to the name to use in `detail`.
 */
export function findings(votes, options = {}) {
  const nameOf = (model) => options.names?.[model] ?? model;
  const found = [];

  // Pace and one-sidedness are judged on the votes that count: a vote that
  // is already left out can't be moving the leaderboard.
  const counted = votes.filter(isCounted);
  const everyone = new Map(); // model -> { shown, picked }, over all counted votes
  for (const vote of counted) {
    for (const [model, picked] of sides(vote)) {
      const all = everyone.get(model) ?? { shown: 0, picked: 0 };
      all.shown += 1;
      if (picked) all.picked += 1;
      everyone.set(model, all);
    }
  }

  for (const [voter, own] of groupBy(counted, 'voter_id')) {
    if (own.length >= FAST_MIN_VOTES) {
      const pace = median(own.map((v) => Number(v.think_ms)));
      if (pace < FAST_MEDIAN_MS) {
        found.push({
          kind: 'fast',
          target: 'voter',
          key: voter,
          votes: own.length,
          detail: `took ${(pace / 1000).toFixed(1)} seconds on a typical vote, over ${own.length} votes`,
        });
      }
    }

    const mine = new Map(); // model -> { shown, picked }
    for (const vote of own) {
      for (const [model, picked] of sides(vote)) {
        const seen = mine.get(model) ?? { shown: 0, picked: 0 };
        seen.shown += 1;
        if (picked) seen.picked += 1;
        mine.set(model, seen);
      }
    }
    // Only the model this voter is most lopsided about is reported.
    let worst = null;
    for (const [model, { shown, picked }] of mine) {
      if (shown < SIDED_MIN_MATCHUPS) continue;
      const share = picked / shown;
      if (share < SIDED_SHARE && share > 1 - SIDED_SHARE) continue;
      const all = everyone.get(model);
      const others = { shown: all.shown - shown, picked: all.picked - picked };
      const rate = others.shown ? others.picked / others.shown : 0.5;
      const p = Math.min(Math.max(rate, SIDED_RATE_MIN), SIDED_RATE_MAX);
      // For: this many picks or more. Against: this few or fewer, which is
      // the same as that many misses or more.
      const tail = share >= SIDED_SHARE ? binomialTail(picked, shown, p) : binomialTail(shown - picked, shown, 1 - p);
      if (tail < SIDED_TAIL && (!worst || tail < worst.tail)) worst = { model, shown, picked, others, rate, tail };
    }
    if (worst) {
      const rest = worst.others.shown ? `other voters pick it ${Math.round(worst.rate * 100)}% of the time` : 'no other voter was shown it';
      found.push({
        kind: 'one-sided',
        target: 'voter',
        key: voter,
        votes: own.length,
        detail: `picked ${nameOf(worst.model)} in ${worst.picked} of ${plural(worst.shown, 'matchup')}; ${rest}`,
      });
    }
  }

  // Addresses and networks are judged on every vote they sent, but one whose
  // votes are all left out already has nothing more to void.
  for (const [address, rows] of groupBy(votes, 'ip_hash')) {
    const live = countedIn(rows);
    if (!live) continue;
    const voters = votersIn(rows);
    if (voters >= CROWD_VOTERS) {
      found.push({ kind: 'crowded', target: 'address', key: address, votes: live, detail: `${voters} voter IDs voted from this address, ${plural(rows.length, 'vote')} in all` });
    }
    const peak = busiest(rows);
    if (peak.count >= ADDRESS_BURST_VOTES) {
      found.push({ kind: 'burst', target: 'address', key: address, votes: live, detail: `${peak.count} votes from this address in ${hourFrom(peak.from)}` });
    }
  }

  for (const [network, rows] of groupBy(votes, 'net_hash')) {
    const live = countedIn(rows);
    if (!live) continue;
    const voters = votersIn(rows);
    const peak = busiest(rows);
    const why = [];
    if (peak.count >= NETWORK_BURST_VOTES) why.push(`${peak.count} votes from this network in ${hourFrom(peak.from)}`);
    if (voters >= NETWORK_VOTERS) why.push(`${voters} voter IDs voted from this network, ${plural(rows.length, 'vote')} in all`);
    if (why.length) found.push({ kind: 'burst', target: 'network', key: network, votes: live, detail: why.join('; ') });
  }

  return found.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.votes - a.votes || (a.key < b.key ? -1 : 1));
}

/* Voiding ------------------------------------------------------------------ */

/** The votes column each kind of target is matched on. */
export const COLUMNS = { voter: 'voter_id', address: 'ip_hash', network: 'net_hash' };

const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

// Voter IDs, address hashes and network hashes are all 32 hex digits
// (worker/index.js). Checking that here also keeps anything else out of the SQL.
function target(kind, key) {
  if (!Object.hasOwn(COLUMNS, kind)) throw new Error(`"${kind}" is not something that can be voided. Use voter, address or network.`);
  if (!/^[0-9a-f]{32}$/.test(key ?? '')) throw new Error('Give the key as `npm run arena -- audit` prints it: 32 hex digits.');
  return { column: COLUMNS[kind], value: quote(key) };
}

/**
 * Takes a voter's, address's or network's votes out of the count and blocks
 * it, so the Worker stores its later votes uncounted. `at` is the time to
 * record, ISO 8601.
 */
export function voidStatements(kind, key, note, at) {
  const { column, value } = target(kind, key);
  if (typeof note !== 'string' || !note.trim()) throw new Error('Say why, with --note "<why>".');
  if (Number.isNaN(Date.parse(at))) throw new Error('`at` has to be an ISO 8601 time.');
  return [
    `UPDATE votes SET counted = 0, voided_at = ${quote(at)}, void_note = ${quote(note)} WHERE ${column} = ${value} AND counted = 1;`,
    // The votes just taken out are the ones stamped with this moment. Voiding
    // something that is already blocked adds to its count.
    `INSERT INTO blocks (key, kind, note, votes, created_at)
     VALUES (${value}, ${quote(kind)}, ${quote(note)}, (SELECT COUNT(*) FROM votes WHERE ${column} = ${value} AND counted = 0 AND voided_at = ${quote(at)}), ${quote(at)})
     ON CONFLICT (key) DO UPDATE SET votes = blocks.votes + excluded.votes, note = excluded.note;`,
    ...RECOUNT,
  ];
}

/** Undoes voidStatements: unblocks the target and counts its votes again. */
export function unvoidStatements(kind, key) {
  const { column, value } = target(kind, key);
  return [
    `DELETE FROM blocks WHERE key = ${value} AND kind = ${quote(kind)};`,
    // A vote that something else still blocks (its address, say, when only
    // the voter is being let back in) stays out.
    `UPDATE votes SET counted = 1, voided_at = NULL, void_note = NULL
     WHERE ${column} = ${value} AND voided_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.key IN (votes.voter_id, votes.ip_hash, votes.net_hash));`,
    ...RECOUNT,
  ];
}
