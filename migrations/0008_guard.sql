-- Vote integrity: what `npm run arena -- audit` looks at, and what
-- `npm run arena -- void` writes.

-- A salted hash of the network around the voter's address (IPv4 /24, IPv6
-- /48; worker/guard.js), and the number of the operator that network belongs
-- to. Neither identifies a person; together they show a burst of votes that
-- is spread over neighbouring addresses.
ALTER TABLE votes ADD COLUMN net_hash TEXT;
ALTER TABLE votes ADD COLUMN asn INTEGER;

-- Set when a vote is taken out of the count (counted = 0), with the reason.
-- The vote itself is kept.
ALTER TABLE votes ADD COLUMN voided_at TEXT;
ALTER TABLE votes ADD COLUMN void_note TEXT;

CREATE INDEX votes_net ON votes (net_hash, created_at);

-- Voters, addresses and networks whose votes are no longer counted. They
-- can still vote and are told nothing; their votes are stored uncounted.
CREATE TABLE blocks (
  key TEXT PRIMARY KEY,                -- a voter ID, an address hash or a network hash
  kind TEXT NOT NULL CHECK (kind IN ('voter', 'address', 'network')),
  note TEXT NOT NULL,                  -- why
  votes INTEGER NOT NULL DEFAULT 0,    -- how many votes were voided when it was added
  created_at TEXT NOT NULL
) WITHOUT ROWID;
