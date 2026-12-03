-- Who sent a drawing through the form on the Launch pad ("Already have an
-- SVG?"). Sending needs a Google or Discord sign-in, so each submission
-- belongs to the account it was sent from, and we can write to its sender
-- about their drawings and about taking part in VectorBench.
-- `npm run arena -- submitters` lists them.
--
-- Like partners and applications, one row per identity, kept from the
-- sign-in cookie at the moment of sending: no provider token is kept.

CREATE TABLE submitters (
  id TEXT PRIMARY KEY,                 -- time-sortable, like entries.id
  provider TEXT NOT NULL CHECK (provider IN ('google', 'discord')),
  subject TEXT NOT NULL,               -- the provider's own id for the person
  email TEXT,                          -- as the provider gave it, in lower case
  email_verified INTEGER NOT NULL DEFAULT 0,
  name TEXT,                           -- display name at the provider
  discord_handle TEXT,                 -- from a Discord sign-in, else null
  created_at TEXT NOT NULL,
  last_submitted_at TEXT NOT NULL,
  contacted_at TEXT,                   -- when we last wrote to them (`submitters contacted <id>`)
  note TEXT,                           -- ours; never shown
  UNIQUE (provider, subject)
);

CREATE INDEX submitters_recent ON submitters (last_submitted_at);

ALTER TABLE entries ADD COLUMN submitter_id TEXT REFERENCES submitters (id);
CREATE INDEX entries_submitter ON entries (submitter_id);
