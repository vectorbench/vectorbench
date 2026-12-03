-- Harness partners and the "Preferred harness" ranking (/partners).
--
-- A partner runs our prompts through a model's own lab's agent harness
-- (Codex for OpenAI's models, Claude Code for Anthropic's: `harnesses` in
-- bench.config.mjs) and sends us the drawings with the full setup they were
-- made with. Those drawings make a second ranking, the preferred track: they
-- are only ever paired with each other and have ratings of their own. Our
-- own drawings, and every drawing before this, are the standard track.

-- One application per identity, like the Launch pad's: someone signs in with
-- Google or Discord on /partners, says which harnesses they run and how, and
-- waits. Once approved they sign in again for their partner key, which is
-- shown once; only its SHA-256 is kept, and getting another replaces it.
CREATE TABLE partners (
  id TEXT PRIMARY KEY,                 -- time-sortable, like entries.id
  provider TEXT NOT NULL CHECK (provider IN ('google', 'discord')),
  subject TEXT NOT NULL,               -- the provider's own id for the person
  email TEXT,                          -- as the provider gave it, in lower case
  email_verified INTEGER NOT NULL DEFAULT 0,
  name TEXT,                           -- display name at the provider
  discord_handle TEXT,                 -- from a Discord sign-in, else null
  credit_platform TEXT NOT NULL CHECK (credit_platform IN ('x', 'discord')),
  credit_handle TEXT NOT NULL,         -- without the leading @
  credit_user_id TEXT,                 -- Discord numeric id, for the profile link
  harnesses TEXT NOT NULL,             -- JSON array of harness ids they applied for (and, once approved, may submit for)
  setup TEXT NOT NULL,                 -- how they run them, in their words
  links TEXT,                          -- optional: their X, site, work
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'suspended')),
  note TEXT,                           -- ours, from `partners approve --note`; never shown
  key_hash TEXT UNIQUE,                -- SHA-256 of the partner key issued last; null until one is
  key_issued_at TEXT,
  last_used_at TEXT,                   -- the key, last
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  notified_at TEXT,                    -- when the decision was emailed
  UNIQUE (provider, subject)
);

CREATE INDEX partners_status ON partners (status, created_at);

-- The full parameters of one model setup in one harness. Every drawing a
-- partner sends belongs to one, so each drawing's setup is on record.
CREATE TABLE partner_setups (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES partners (id),
  harness TEXT NOT NULL,               -- a harness id from bench.config.mjs
  harness_version TEXT NOT NULL,
  model_id TEXT NOT NULL REFERENCES models (id),
  effort TEXT NOT NULL,                -- the reasoning setting, as the harness names it
  params TEXT NOT NULL,                -- JSON: the rest of what they told us (worker/partner.js SETUP_FIELDS)
  created_at TEXT NOT NULL
);

CREATE INDEX partner_setups_partner ON partner_setups (partner_id, created_at);

-- Which ranking a drawing belongs to. Partner drawings are source
-- 'community' (the source check can't change without rebuilding the table)
-- and carry their partner and setup.
ALTER TABLE entries ADD COLUMN track TEXT NOT NULL DEFAULT 'standard' CHECK (track IN ('standard', 'preferred'));
ALTER TABLE entries ADD COLUMN partner_id TEXT REFERENCES partners (id);
ALTER TABLE entries ADD COLUMN setup_id TEXT REFERENCES partner_setups (id);
ALTER TABLE entries ADD COLUMN harness TEXT;           -- the setup's harness id, kept here so the pool needn't join
ALTER TABLE entries ADD COLUMN run TEXT;               -- JSON from the partner: ranAt, durationSeconds, tokens, log

CREATE INDEX entries_partner ON entries (partner_id, prompt_id, model_id);
CREATE INDEX entries_setup ON entries (setup_id);

-- Which ranking a vote counts toward: that of the two drawings it was cast on,
-- which are always dealt from the same track.
ALTER TABLE votes ADD COLUMN track TEXT NOT NULL DEFAULT 'standard';

-- The standard track keeps pair_counts and ratings. Every other track's
-- running totals and last fit are kept here, in the same shape, by track.
-- The vote count of a track is meta 'votes_total:<track>'.
CREATE TABLE track_pair_counts (
  track TEXT NOT NULL,
  model_a TEXT NOT NULL,
  model_b TEXT NOT NULL,
  wins_a INTEGER NOT NULL DEFAULT 0,
  wins_b INTEGER NOT NULL DEFAULT 0,
  ties INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (track, model_a, model_b)
) WITHOUT ROWID;

CREATE TABLE track_ratings (
  track TEXT NOT NULL,
  model_id TEXT NOT NULL,
  rating REAL NOT NULL,
  low REAL NOT NULL,
  high REAL NOT NULL,
  rank INTEGER NOT NULL,
  votes INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  ties INTEGER NOT NULL,
  PRIMARY KEY (track, model_id)
) WITHOUT ROWID;

INSERT INTO meta (key, value) VALUES ('votes_total:preferred', '0');
