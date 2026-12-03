-- Every email sent to an @vectorbench.ai address that Email Routing hands to
-- the vectorbench-mail Worker. One row per message.
CREATE TABLE messages (
  id TEXT PRIMARY KEY,              -- time-sortable: base36 ms timestamp + random suffix
  received_at TEXT NOT NULL,        -- ISO 8601, UTC
  envelope_from TEXT NOT NULL,      -- SMTP MAIL FROM
  envelope_to TEXT NOT NULL,        -- SMTP RCPT TO, e.g. admin@vectorbench.ai
  from_name TEXT,
  from_address TEXT,
  to_header TEXT,
  cc_header TEXT,
  reply_to TEXT,
  subject TEXT,
  message_id TEXT,
  in_reply_to TEXT,
  references_header TEXT,
  text_body TEXT,
  html_body TEXT,
  attachments TEXT,                 -- JSON: [{ "filename", "mimeType", "size" }]
  raw_size INTEGER NOT NULL,
  raw BLOB,                         -- original MIME, kept when it fits in a D1 row
  spf TEXT,                         -- from Cloudflare's Authentication-Results
  dkim TEXT,
  dmarc TEXT,
  forwarded_to TEXT,
  forward_error TEXT,
  read_at TEXT
);

CREATE INDEX messages_received_at ON messages (received_at DESC);
