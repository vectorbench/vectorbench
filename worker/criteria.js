// Judging by criterion: after a vote, which SVG was better on each of the
// criteria in bench.config.mjs, or that they were even. Optional, and apart
// from the ratings: the leaderboard's criteria chart is drawn from these.

import { criteria } from '../bench.config.mjs';

export const CRITERION_OUTCOMES = new Set(['left', 'right', 'tie']);

// A judgment can be added or changed for this long after its vote.
export const CRITERIA_WINDOW_MS = 30 * 60 * 1000;

// A model's win rate on a criterion is shown once it has this many judgments on it.
export const CRITERIA_MIN_JUDGMENTS = 20;

/** The ids a pair can be judged on: all of them, less the ones that need motion when neither SVG moves. */
export const criteriaFor = (animated) => criteria.filter((c) => c.when !== 'animated' || animated).map((c) => c.id);

/** As the pages and the API name them. */
export const criteriaList = () => criteria.map(({ id, name, short, hint }) => ({ id, name, short, hint }));

/** Judgments of counted votes in the current round, grouped; one row per criterion, outcome and pair of models. */
export const CRITERIA_COUNTS = `
  SELECT c.criterion, c.outcome, v.left_model, v.right_model, COUNT(*) AS n
  FROM criteria_votes c JOIN votes v ON v.matchup_id = c.matchup_id
  WHERE v.counted = 1 AND v.created_at >= COALESCE((SELECT value FROM meta WHERE key = 'round_from'), '')
  GROUP BY c.criterion, c.outcome, v.left_model, v.right_model`;

/**
 * Those rows as each model's record on each criterion:
 * Map(model id -> { criterion id: { judgments, wins, losses, ties } }).
 */
export function tally(rows) {
  const known = new Set(criteria.map((c) => c.id));
  const byModel = new Map();
  const record = (model, criterion) => {
    if (!byModel.has(model)) byModel.set(model, {});
    return (byModel.get(model)[criterion] ??= { judgments: 0, wins: 0, losses: 0, ties: 0 });
  };
  for (const row of rows) {
    if (!known.has(row.criterion) || row.left_model === row.right_model) continue;
    const left = record(row.left_model, row.criterion);
    const right = record(row.right_model, row.criterion);
    left.judgments += row.n;
    right.judgments += row.n;
    if (row.outcome === 'tie') {
      left.ties += row.n;
      right.ties += row.n;
    } else {
      const [won, lost] = row.outcome === 'left' ? [left, right] : [right, left];
      won.wins += row.n;
      lost.losses += row.n;
    }
  }
  return byModel;
}

/** Share of judgments won, an even one counting as half; null with none. */
export const winRate = ({ judgments, wins, ties }) => (judgments ? (wins + ties / 2) / judgments : null);
