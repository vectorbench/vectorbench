-- News drafts on /dash, by how fresh they are: when the source message was
-- posted, how many reactions it has drawn, and the pictures it carried.
ALTER TABLE x_posts ADD COLUMN source_at TEXT;                 -- when the Discord message was posted (read from its id)
ALTER TABLE x_posts ADD COLUMN reacts INTEGER NOT NULL DEFAULT 0; -- reactions on the source message(s), as last read

-- A Discord message id is a snowflake: milliseconds since 2015 in the high bits.
UPDATE x_posts
   SET source_at = strftime('%Y-%m-%dT%H:%M:%fZ', ((CAST(substr(source_ref, instr(source_ref, ':') + 1) AS INTEGER) >> 22) + 1420070400000) / 1000.0, 'unixepoch')
 WHERE source_ref IS NOT NULL;

-- Pictures carried over from the source wait beside the draft (attached = 0)
-- until the owner picks them. Only attached pictures go out with the post.
ALTER TABLE x_media ADD COLUMN attached INTEGER NOT NULL DEFAULT 1;
ALTER TABLE x_media ADD COLUMN origin TEXT;                    -- 'source': carried over by the news reader
