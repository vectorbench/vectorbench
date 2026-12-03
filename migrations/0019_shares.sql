-- The short number in a drawing's share link (worker/share.js): ten random
-- digits, given to a drawing the first time a vote shows its model. A link
-- can't be built from the drawing's id, which is in every picture the arena
-- deals, so it tells nobody which model drew a drawing before they vote.
CREATE TABLE shares (
  entry_id TEXT PRIMARY KEY REFERENCES entries (id),
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
