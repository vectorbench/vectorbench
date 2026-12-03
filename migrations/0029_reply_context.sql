-- Grok Bot's held replies (worker/bot.js), made quick to judge and to learn from:
-- under_text is the post a held reply or quote answers, as X's public embed
-- gives it ("@handle (Name): words"), shown above the draft on /dash; draft_text
-- is what the bot wrote, kept when the owner edits the words before sending,
-- so `recent_posts` can show the bot how he changed it.
ALTER TABLE x_posts ADD COLUMN under_text TEXT;
ALTER TABLE x_posts ADD COLUMN draft_text TEXT;
