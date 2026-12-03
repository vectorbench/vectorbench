-- Indexes for the reads that scanned whole tables.
--
-- votes_round: the current round's votes (loadPool's pair and prompt tallies,
-- worker/round.js) are a range of this index, and it covers those queries,
-- so they never touch the table.
CREATE INDEX IF NOT EXISTS votes_round ON votes (counted, created_at, left_model, right_model, prompt_id);

-- entries_model: the reasoning settings of the two models in a vote
-- (modelEfforts) and boardGate's "has this model drawn anything" check.
CREATE INDEX IF NOT EXISTS entries_model ON entries (model_id, status, effort);
