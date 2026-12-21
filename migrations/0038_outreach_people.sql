-- The outreach tracker, per person and channel: one party (lab) can have
-- several rows, one for each person written to and each way of writing to
-- them, and every message out or in is kept as a touch.
--
-- A new status, talking (a conversation is under way), sits between replied
-- and granted. The status CHECK is part of the table, so the table is rebuilt
-- with every column and row it had; its only index is the primary key's.
-- Nothing else (index, view, trigger or foreign key) names it.

CREATE TABLE outreach_rebuilt (
  id TEXT PRIMARY KEY,                 -- slug; per person: <lab>-<surname>-<channel>
  lab TEXT NOT NULL,                   -- the party it is with (the group on /dash)
  title TEXT NOT NULL,                 -- the ask, in a few words
  url TEXT,                            -- where it's made (form, program page, profile)
  file TEXT,                           -- the draft in the repo
  ask TEXT,                            -- what it asks for; on a LinkedIn row, the note to paste
  next TEXT,                           -- the next step while it's still to do
  sort INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'sent', 'replied', 'talking', 'granted', 'declined', 'parked')),
  note TEXT,                           -- ours: who it went to, what they said
  due TEXT,                            -- YYYY-MM-DD: a deadline, or when to follow up
  sent_at TEXT,
  updated_at TEXT NOT NULL,
  agent TEXT CHECK (agent IS NULL OR agent IN ('working', 'approval', 'question')),
  agent_ask TEXT,
  agent_session TEXT,
  agent_at TEXT,
  person TEXT,                         -- who it is to; null on the older per-program rows
  role TEXT,                           -- their role, in a few words
  channel TEXT CHECK (channel IS NULL OR channel IN ('email', 'x', 'linkedin', 'form', 'program')),
  address TEXT,                        -- the email address or handle written to
  wave INTEGER                         -- the campaign wave; null for older rows
);

INSERT INTO outreach_rebuilt (id, lab, title, url, file, ask, next, sort, status, note, due, sent_at, updated_at, agent, agent_ask, agent_session, agent_at)
  SELECT id, lab, title, url, file, ask, next, sort, status, note, due, sent_at, updated_at, agent, agent_ask, agent_session, agent_at FROM outreach;

DROP TABLE outreach;
ALTER TABLE outreach_rebuilt RENAME TO outreach;

-- The older rows went through a program's application or a contact form (the
-- forum post counts as a form). The owner's own chores, under "Yours", have no channel.
UPDATE outreach SET channel = 'program'
  WHERE id IN ('openai-rap', 'google-startups', 'anthropic-startups', 'anthropic-cvp', 'alibaba');
UPDATE outreach SET channel = 'form' WHERE channel IS NULL AND lab <> 'Yours';

-- Each message out (a letter, a post, a note) or in (a reply), newest last.
-- No foreign key: a later rebuild of outreach must not take the history with it.
CREATE TABLE outreach_touches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  row_id TEXT NOT NULL,                -- outreach.id
  at TEXT NOT NULL,                    -- ISO 8601, UTC
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  channel TEXT CHECK (channel IS NULL OR channel IN ('email', 'x', 'linkedin', 'form', 'program')),
  summary TEXT NOT NULL,
  ref TEXT                             -- a letter's fingerprint, a mail message id, or a post URL
);

CREATE INDEX outreach_touches_row ON outreach_touches (row_id, at);
