// Rounds. When the drawings themselves are replaced (a new request, a new
// way of asking), the ratings start again from the votes on the new
// drawings, but only once there are enough of them to trust. Until then the
// older votes still count, so the leaderboard never goes blank.
//
//   meta 'round_pending'  when the new drawings went live (ISO time); set by
//                         `npm run arena -- round start`
//   meta 'round_from'     votes before this time no longer count
//
// The cron (worker/index.js) switches as soon as the votes cast since
// 'round_pending' reach ROUND_VOTES in all and ROUND_VOTES_PER_MODEL for every
// model in the arena: the time moves to 'round_from' and the totals are
// rebuilt from those votes alone. Every recount after that keeps to it. The
// older votes stay in the table, marked as they were; they just aren't added.

// The same bar the leaderboard opens at (worker/index.js OPENS_AT_VOTES).
export const ROUND_VOTES = 1000;
export const ROUND_VOTES_PER_MODEL = 100;

const FROM = `COALESCE((SELECT value FROM meta WHERE key = 'round_from'), '')`;

/** Rebuilds the running totals (pair_counts, meta 'votes_total') from the votes that count. */
export const RECOUNT = [
  `DELETE FROM pair_counts;`,
  `INSERT INTO pair_counts (model_a, model_b, wins_a, wins_b, ties)
   SELECT MIN(left_model, right_model), MAX(left_model, right_model),
     SUM(CASE WHEN (outcome = 'left' AND left_model < right_model) OR (outcome = 'right' AND right_model < left_model) THEN 1 ELSE 0 END),
     SUM(CASE WHEN (outcome = 'left' AND left_model > right_model) OR (outcome = 'right' AND right_model > left_model) THEN 1 ELSE 0 END),
     SUM(CASE WHEN outcome IN ('tie', 'both_bad') THEN 1 ELSE 0 END)
   FROM votes WHERE counted = 1 AND created_at >= ${FROM} GROUP BY 1, 2;`,
  `INSERT INTO meta (key, value) VALUES ('votes_total', (SELECT COUNT(*) FROM votes WHERE counted = 1 AND created_at >= ${FROM}))
   ON CONFLICT (key) DO UPDATE SET value = excluded.value;`,
  // Makes the next leaderboard read refit the ratings.
  `DELETE FROM meta WHERE key IN ('ratings_votes', 'ratings_at');`,
];

/**
 * Votes cast since `since`: how many in all, and the fewest any model in the
 * arena (active, with a live drawing) has. ?1 is `since`.
 */
export const PROGRESS = `
  WITH sides AS (
    SELECT left_model AS model FROM votes WHERE counted = 1 AND created_at >= ?1
    UNION ALL
    SELECT right_model FROM votes WHERE counted = 1 AND created_at >= ?1
  ), playing AS (
    SELECT m.id FROM models m
    WHERE m.active = 1 AND EXISTS (SELECT 1 FROM entries e WHERE e.model_id = m.id AND e.status = 'live')
  )
  SELECT
    (SELECT COUNT(*) FROM votes WHERE counted = 1 AND created_at >= ?1) AS votes,
    (SELECT MIN(n) FROM (SELECT (SELECT COUNT(*) FROM sides WHERE sides.model = playing.id) AS n FROM playing)) AS fewest,
    (SELECT COUNT(*) FROM playing) AS models`;

/** Switches to the pending round if its votes are in. Answers with how far it has got. */
export async function advanceRound(env) {
  const pending = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'round_pending'`).first();
  if (!pending) return null;
  const progress = await env.DB.prepare(PROGRESS).bind(pending.value).first();
  const ready = progress.votes >= ROUND_VOTES && (progress.fewest ?? 0) >= ROUND_VOTES_PER_MODEL;
  if (!ready) return { since: pending.value, ...progress, switched: false };
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('round_from', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(pending.value),
    env.DB.prepare(`DELETE FROM meta WHERE key = 'round_pending'`),
    ...RECOUNT.map((sql) => env.DB.prepare(sql)),
  ]);
  return { since: pending.value, ...progress, switched: true };
}
