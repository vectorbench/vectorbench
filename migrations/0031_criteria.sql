-- Judging a pair by criterion. After a vote is in, the voter can say which
-- SVG was better on each of the criteria in bench.config.mjs (`criteria`), or
-- that they were even. It is optional and never changes the vote or the
-- ratings: the leaderboard's criteria chart is drawn from these alone.
--
-- A judgment belongs to its vote (the matchup's id) and is counted only while
-- that vote is: voiding a vote, or starting a new round, takes its judgments
-- out of the chart the same way.
CREATE TABLE criteria_votes (
  matchup_id TEXT NOT NULL,            -- votes.matchup_id
  criterion TEXT NOT NULL,             -- an id from bench.config.mjs `criteria`
  outcome TEXT NOT NULL CHECK (outcome IN ('left', 'right', 'tie')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (matchup_id, criterion)
) WITHOUT ROWID;
