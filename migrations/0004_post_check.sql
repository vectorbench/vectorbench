-- The result of comparing a drawing's SVG code with the picture in its X
-- post (scripts/match.mjs). Null: not checked.
ALTER TABLE entries ADD COLUMN post_checked_at TEXT;
ALTER TABLE entries ADD COLUMN post_changed REAL;   -- share of the picture that differed; a pass is at most 0.002
