-- The owner's dashboard (/dash, worker/dash.js): posts for @VectorBench on X,
-- from a draft to the post that went out. Drafts come from the news reader
-- (scripts/news.mjs, which reads a few Discord channels on the owner's PC) or
-- are written on the dashboard. Nothing is posted until the owner sends it.
CREATE TABLE x_posts (
  id TEXT PRIMARY KEY,                 -- time-sortable: base36 ms timestamp + random suffix
  kind TEXT NOT NULL CHECK (kind IN ('release', 'news', 'site')),
  priority INTEGER NOT NULL DEFAULT 0, -- releases 2, news 1, our own 0: the order of the queue
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sending', 'sent', 'failed', 'dismissed')),
  text TEXT NOT NULL,
  quote INTEGER NOT NULL DEFAULT 0,    -- 1: post it as a quote of source_url (an X post)
  source TEXT,                         -- which feed it came from, e.g. 'feed-1'
  source_ref TEXT UNIQUE,              -- '<channel id>:<message id>': a message is drafted from once
  source_url TEXT,                     -- the X post or page the news is about
  source_text TEXT,                    -- what the message said, shown beside the draft
  x_id TEXT,                           -- once sent
  x_url TEXT,
  error TEXT,                          -- what X said, if sending failed
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE INDEX x_posts_queue ON x_posts (status, priority DESC, created_at DESC);

-- Pictures attached to a post. The bytes are in the MEDIA bucket under the id.
CREATE TABLE x_media (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES x_posts (id) ON DELETE CASCADE,
  type TEXT NOT NULL,                  -- image/png, image/jpeg, image/gif, image/webp
  name TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX x_media_post ON x_media (post_id, created_at);
