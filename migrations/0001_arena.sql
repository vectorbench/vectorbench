-- The voting arena: models draw the same prompt, visitors pick the better
-- drawing, and the leaderboard is fitted from those votes (worker/rating.js).

CREATE TABLE models (
  id TEXT PRIMARY KEY,                 -- slug, e.g. "vela-1"
  name TEXT NOT NULL,                  -- as shown on the leaderboard
  provider TEXT,
  active INTEGER NOT NULL DEFAULT 1,   -- 0: no new matchups; keeps its votes and rating
  created_at TEXT NOT NULL             -- ISO 8601, UTC (all timestamps are)
);

CREATE TABLE prompts (
  id TEXT PRIMARY KEY,                 -- slug
  text TEXT NOT NULL,                  -- what the models were asked to draw
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- One drawing: a model's SVG for a prompt. Ours are 'house'; visitors' are
-- 'community' and wait in 'pending' until someone reviews them.
CREATE TABLE entries (
  id TEXT PRIMARY KEY,                 -- time-sortable: base36 ms timestamp + random suffix
  prompt_id TEXT NOT NULL REFERENCES prompts (id),
  model_id TEXT REFERENCES models (id),-- null when the submitter named a model we don't list yet
  model_claim TEXT,                    -- the submitter's own words for that model
  svg TEXT NOT NULL,                   -- checked by worker/svg.js before it gets here
  svg_hash TEXT NOT NULL UNIQUE,       -- SHA-256 of svg: the same drawing can't be entered twice
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'live', 'rejected', 'retired')),
  source TEXT NOT NULL CHECK (source IN ('house', 'community')),
  credit_platform TEXT CHECK (credit_platform IN ('x', 'discord')),
  credit_handle TEXT,                  -- without the leading @
  credit_user_id TEXT,                 -- Discord numeric id: the only thing a Discord profile link can be built from
  ip_hash TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  review_note TEXT
);

CREATE INDEX entries_pool ON entries (status, prompt_id, model_id);
CREATE INDEX entries_ip ON entries (ip_hash, created_at);

-- A pair of drawings we showed someone. A vote is only accepted for a
-- matchup we issued, to the visitor we issued it to, once.
CREATE TABLE matchups (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL,
  left_entry TEXT NOT NULL,
  right_entry TEXT NOT NULL,
  voter_id TEXT NOT NULL,              -- random id kept in the visitor's cookie
  ip_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX matchups_created ON matchups (created_at);
CREATE INDEX matchups_ip ON matchups (ip_hash, created_at);

CREATE TABLE votes (
  matchup_id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL,
  left_entry TEXT NOT NULL,
  right_entry TEXT NOT NULL,
  left_model TEXT NOT NULL,
  right_model TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('left', 'right', 'tie', 'both_bad')),
  voter_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  think_ms INTEGER NOT NULL,           -- from being shown the pair to voting
  counted INTEGER NOT NULL DEFAULT 1,  -- 0: kept for the record, left out of ratings (`npm run arena -- recount`)
  created_at TEXT NOT NULL
);

CREATE INDEX votes_voter ON votes (voter_id, created_at);
CREATE INDEX votes_ip ON votes (ip_hash, created_at);

-- Running totals per pair of models, model_a < model_b. Updated with every
-- vote so fitting ratings never has to scan the votes table.
CREATE TABLE pair_counts (
  model_a TEXT NOT NULL,
  model_b TEXT NOT NULL,
  wins_a INTEGER NOT NULL DEFAULT 0,
  wins_b INTEGER NOT NULL DEFAULT 0,
  ties INTEGER NOT NULL DEFAULT 0,     -- "tie" and "both are bad"
  PRIMARY KEY (model_a, model_b)
) WITHOUT ROWID;

-- The published leaderboard: the last fit, replaced as a whole.
CREATE TABLE ratings (
  model_id TEXT PRIMARY KEY,
  rating REAL NOT NULL,
  low REAL NOT NULL,                   -- 95% interval
  high REAL NOT NULL,
  rank INTEGER NOT NULL,
  votes INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  ties INTEGER NOT NULL
);

-- ip_salt, votes_total, ratings_votes, ratings_at
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

INSERT INTO meta (key, value) VALUES ('votes_total', '0');
