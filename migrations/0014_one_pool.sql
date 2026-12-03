-- One pool, one ranking. 0011_partners.sql put partners' drawings in a
-- second ranking of their own, only ever paired with each other. Now every
-- live drawing of a prompt can meet every other, whoever made it and however,
-- and every counted vote counts toward the one leaderboard.
--
-- A partner's drawing still carries its partner, its setup and its run
-- (entries.partner_id, setup_id, run). What it was made with stays on record
-- with the setup (partner_setups); it is no longer on the drawing.

-- The running totals, rebuilt from every counted vote of the current round,
-- the way worker/round.js recounts them: votes that counted toward the second
-- ranking now count here.
DELETE FROM pair_counts;
INSERT INTO pair_counts (model_a, model_b, wins_a, wins_b, ties)
SELECT MIN(left_model, right_model), MAX(left_model, right_model),
  SUM(CASE WHEN (outcome = 'left' AND left_model < right_model) OR (outcome = 'right' AND right_model < left_model) THEN 1 ELSE 0 END),
  SUM(CASE WHEN (outcome = 'left' AND left_model > right_model) OR (outcome = 'right' AND right_model > left_model) THEN 1 ELSE 0 END),
  SUM(CASE WHEN outcome IN ('tie', 'both_bad') THEN 1 ELSE 0 END)
FROM votes
WHERE counted = 1 AND created_at >= COALESCE((SELECT value FROM meta WHERE key = 'round_from'), '')
GROUP BY 1, 2;

INSERT INTO meta (key, value)
VALUES ('votes_total', (SELECT COUNT(*) FROM votes
                        WHERE counted = 1 AND created_at >= COALESCE((SELECT value FROM meta WHERE key = 'round_from'), '')))
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

-- The second ranking's totals, its last fit and its meta keys
-- (votes_total:preferred, ratings_votes:preferred, ratings_at:preferred).
DROP TABLE track_pair_counts;
DROP TABLE track_ratings;
DELETE FROM meta WHERE key LIKE '%:preferred';

-- Makes the next leaderboard read refit the ratings from the new totals.
DELETE FROM meta WHERE key IN ('ratings_votes', 'ratings_at');

-- No index, key or other column's check names these, so they can be dropped
-- in place (entries.track's CHECK is its own and goes with it).
ALTER TABLE entries DROP COLUMN track;
ALTER TABLE entries DROP COLUMN harness;
ALTER TABLE votes DROP COLUMN track;
