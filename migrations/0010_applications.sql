-- Applying for the Launch pad. Someone signs in with Google or Discord on
-- /apply, says who they are and what they can run, and waits. We decide by
-- hand (`npm run arena -- applications`). Once approved, signing in again
-- issues their invite code, which is shown once; signing in later can issue
-- a fresh one, which switches the last one off.
--
-- One application per identity: (provider, subject). It can be edited while
-- it is pending and not after. No sign-in token is ever stored.
CREATE TABLE applications (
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
  models TEXT NOT NULL,                -- which models and APIs they can run
  plan TEXT NOT NULL,                  -- what they'd like to do
  links TEXT,                          -- optional: their X, site, work
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  note TEXT,                           -- ours, from `applications approve --note`; never shown
  invite_id TEXT REFERENCES invites (id),  -- the code issued last
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  notified_at TEXT,                    -- when the decision was emailed
  UNIQUE (provider, subject)
);

CREATE INDEX applications_status ON applications (status, created_at);
