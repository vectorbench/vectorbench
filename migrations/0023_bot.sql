-- Grok Bot runs @VectorBench on X through /mcp (worker/bot.js).
-- Its posts land in x_posts like any other, marked by author; a reply it
-- writes is kept as a draft for the owner to send from /dash.
ALTER TABLE x_posts ADD COLUMN author TEXT;   -- null: the owner or the news reader; 'grok': Grok Bot
ALTER TABLE x_posts ADD COLUMN reply_to TEXT; -- the X post id this answers, if it is a reply

CREATE INDEX x_posts_author ON x_posts (author, created_at);

-- What happened on the site that is worth a post: a model ranked for the
-- first time, a new leader, a model joining. Written by the cron, read by
-- the bot's `events` tool and sent to its webhook.
CREATE TABLE bot_events (
  id TEXT PRIMARY KEY,                 -- time-sortable
  kind TEXT NOT NULL,                  -- 'joined' | 'ranked' | 'leader'
  data TEXT NOT NULL,                  -- JSON
  created_at TEXT NOT NULL
);

CREATE INDEX bot_events_at ON bot_events (created_at);
