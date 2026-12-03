-- The Launch pad: invited producers run a prompt through their own model in
-- the browser. Each has a code, tied to the name their drawings are credited
-- to. Only the code's SHA-256 is kept; the code is shown once, when issued
-- (`npm run arena -- invite add`).
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL CHECK (platform IN ('x', 'discord')),
  handle TEXT NOT NULL,                -- without the leading @
  user_id TEXT,                        -- Discord numeric id, for the profile link
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,   -- 0: the code no longer opens anything
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

-- The holding pen. A drawing made on the Launch pad for one of our prompts
-- waits here until the prompt has drawings from at least two other models to
-- face; then it becomes a pending entry and its row here is deleted. Rows
-- that are still waiting after the hold window (worker/index.js) are deleted
-- by the cron, so nothing stays here for as long as a day.
CREATE TABLE launches (
  id TEXT PRIMARY KEY,                 -- time-sortable, like entries.id
  invite_id TEXT NOT NULL REFERENCES invites (id),
  prompt_id TEXT NOT NULL REFERENCES prompts (id),
  model_id TEXT REFERENCES models (id),
  model_claim TEXT,                    -- the slug that was called, when it isn't a listed model
  model_key TEXT NOT NULL,             -- tells models apart: model_id, or the claim in lower case
  svg TEXT NOT NULL,
  svg_hash TEXT NOT NULL UNIQUE,
  run TEXT,                            -- JSON: how it was asked (worker/invite.js runLog); never a key
  created_at TEXT NOT NULL
);

CREATE INDEX launches_prompt ON launches (prompt_id, created_at);
CREATE INDEX launches_invite ON launches (invite_id, created_at);

-- An entry that came through the Launch pad says whose code made it and how
-- it was asked.
ALTER TABLE entries ADD COLUMN invite_id TEXT REFERENCES invites (id);
ALTER TABLE entries ADD COLUMN launch TEXT;

CREATE INDEX entries_invite ON entries (invite_id, created_at);
