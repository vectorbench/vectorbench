-- Accounts Grok Bot followed as @VectorBench through the follow tool on /mcp
-- (worker/bot.js): leak and signal trackers, benchmark makers and the people
-- who post results, creators we reply to. One row an account, so it never
-- follows twice and can say who it already follows.
CREATE TABLE bot_follows (
  handle TEXT PRIMARY KEY,   -- lower case, no @
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL,      -- in the bot's words: why this account
  status TEXT NOT NULL,      -- 'following', or 'pending' for a protected account
  created_at TEXT NOT NULL
);
