-- A drawing can point at the X post it came from. The post's words and
-- author are copied here once, from X's public embed endpoint, so the card
-- under the drawing renders without calling X on every view.
ALTER TABLE entries ADD COLUMN post_url TEXT;     -- https://x.com/<handle>/status/<id>
ALTER TABLE entries ADD COLUMN post_id TEXT;      -- what the like, repost and reply links act on
ALTER TABLE entries ADD COLUMN post_text TEXT;    -- null until fetched (worker/xpost.js)
ALTER TABLE entries ADD COLUMN post_author TEXT;  -- display name
ALTER TABLE entries ADD COLUMN post_handle TEXT;  -- without the @
ALTER TABLE entries ADD COLUMN post_date TEXT;    -- as X prints it, e.g. "March 21, 2006"
