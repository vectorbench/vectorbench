-- The open drawings dataset (scripts/export-public.mjs). Our own drawings go
-- in it as a matter of course. A drawing someone else sent goes in only if
-- they ticked the box when they sent it: /terms asks for that permission
-- separately from the one to show the drawing in the benchmark.
--
-- A Launch pad drawing carries the answer from `launches` into `entries`
-- when it is entered for review.

ALTER TABLE entries ADD COLUMN dataset_ok INTEGER NOT NULL DEFAULT 0;
ALTER TABLE launches ADD COLUMN dataset_ok INTEGER NOT NULL DEFAULT 0;
