-- The credits outreach to the labs, tracked on /dash: one row per ask.
-- The drafts themselves live in outreach/labs/*.md; this keeps where each
-- one stands, so the dashboard can say what to do next.
CREATE TABLE outreach (
  id TEXT PRIMARY KEY,                 -- slug
  lab TEXT NOT NULL,                   -- who the ask is to
  title TEXT NOT NULL,                 -- the ask, in a few words
  url TEXT,                            -- where it's made (form, program page); null for an email
  file TEXT,                           -- the draft in the repo
  ask TEXT,                            -- what it asks for
  next TEXT,                           -- the next step while it's still to do
  sort INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'sent', 'replied', 'granted', 'declined', 'parked')),
  note TEXT,                           -- ours: who it went to, what they said
  due TEXT,                            -- YYYY-MM-DD: a deadline, or when to follow up
  sent_at TEXT,
  updated_at TEXT NOT NULL
);

-- The private repository seeds this table with our own asks; they are left
-- out of the public copy. /dash lists whatever rows you add.
