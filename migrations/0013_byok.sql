-- The Launch pad without invite codes. Anyone can run a model there on
-- their own API key (the browser calls the provider; we never see the key).
-- Sending a drawing of one of our prompts needs a Google or Discord sign-in,
-- like the paste form, so a Launch pad drawing belongs to a submitter
-- (0012_submitters.sql) instead of an invite. /apply, which handed out the
-- codes, is gone, and so are its applications.
--
-- When this ran, the live database had no invites, no applications and no
-- Launch pad drawings, so nothing is carried over.

-- Nothing refers to the applications or to the waiting Launch pad drawings,
-- so both can go with foreign keys on. Dropping launches drops its indexes.
DROP TABLE applications;
DROP TABLE launches;

-- The holding pen, as in 0005_launch.sql and 0006_private.sql, now keyed by
-- the account that sent the drawing. The credit is chosen with each run
-- (none, an X handle, or the Discord account they signed in with), so it is
-- kept here and copied into the entry when the drawing is entered.
CREATE TABLE launches (
  id TEXT PRIMARY KEY,                 -- time-sortable, like entries.id
  submitter_id TEXT NOT NULL REFERENCES submitters (id),
  prompt_id TEXT NOT NULL REFERENCES prompts (id),
  model_id TEXT REFERENCES models (id),
  model_claim TEXT,                    -- the slug that was called, when it isn't a listed model
  model_key TEXT NOT NULL,             -- tells models apart: model_id, or the claim in lower case
  svg TEXT NOT NULL,
  svg_hash TEXT NOT NULL UNIQUE,
  run TEXT,                            -- JSON: how it was asked (worker/launch.js runLog); never a key
  credit_platform TEXT CHECK (credit_platform IN ('x', 'discord')),
  credit_handle TEXT,                  -- without the leading @
  credit_user_id TEXT,                 -- Discord numeric id, for the profile link
  private INTEGER NOT NULL DEFAULT 0,  -- 1: waits for its maker to say it may be hosted
  created_at TEXT NOT NULL
);

CREATE INDEX launches_prompt ON launches (prompt_id, created_at);
CREATE INDEX launches_submitter ON launches (submitter_id, created_at);
CREATE INDEX launches_private ON launches (private, submitter_id, created_at);

-- When we last emailed this person about their private drawings, so they
-- are written to at most every 12 hours (worker/index.js askPermission).
ALTER TABLE submitters ADD COLUMN asked_at TEXT;

-- The invites table stays, empty, and so does entries.invite_id: it is a
-- foreign key to invites, and SQLite can only drop such a column by
-- rebuilding entries, the table every drawing lives in. Nothing writes
-- either any more. Its index has no use left.
DROP INDEX entries_invite;
