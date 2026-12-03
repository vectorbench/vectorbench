-- A post carries a link to its source under the words, unless the owner
-- switches it off for that post (or it goes out quoting the source instead).
ALTER TABLE x_posts ADD COLUMN link_source INTEGER NOT NULL DEFAULT 1;
