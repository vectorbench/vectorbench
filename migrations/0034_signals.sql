-- Signals: what the trackers notice outside the site, for Grok Bot to post
-- about (worker/signals.js). Two trackers write here: `models` watches the
-- labs' API model lists for ids that appear or go (worker/track-models.js),
-- `news` watches their changelogs, release notes and news pages
-- (worker/track-news.js). The bot is woken by its webhook and reads them with
-- the `signals` tool on /mcp.
CREATE TABLE signals (
  id TEXT PRIMARY KEY,                 -- time-sortable
  tracker TEXT NOT NULL CHECK (tracker IN ('models', 'news')),
  kind TEXT NOT NULL CHECK (kind IN ('model_new', 'model_gone', 'announcement')),
  lab TEXT NOT NULL,                   -- 'OpenAI', 'Google', ...
  subject TEXT NOT NULL,               -- the model ids, or the announcement's title
  url TEXT,                            -- where it was seen, if that is a page
  data TEXT NOT NULL DEFAULT '{}',     -- JSON: ids, text, picture, ... by tracker
  ref TEXT NOT NULL UNIQUE,            -- '<tracker>:<its own key>': one row per thing noticed
  sighting INTEGER NOT NULL DEFAULT 0, -- 1: a model id the lab hasn't announced. A post naming it waits for the owner
  first_seen_at TEXT NOT NULL,
  confirmed_at TEXT,                   -- null: seen once, not yet told to the bot
  told_at TEXT,                        -- when the bot's webhook was sent it
  created_at TEXT NOT NULL
);

CREATE INDEX signals_at ON signals (created_at);
CREATE INDEX signals_untold ON signals (told_at, confirmed_at);
CREATE INDEX signals_sightings ON signals (sighting, first_seen_at);

-- What each tracker keeps between runs: a source's last list of ids, a
-- page's ETag or hash, when a source was last asked. Keys are '<tracker>:<key>'.
CREATE TABLE signal_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,                 -- JSON
  updated_at TEXT NOT NULL
);
