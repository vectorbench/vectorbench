-- The reasoning setting a drawing was made at ("max", "xhigh", "high"),
-- shown in parentheses after the model's name. It belongs to the drawing,
-- not the model: one model can have drawings made at different settings.
-- Null: not known.
ALTER TABLE entries ADD COLUMN effort TEXT;

-- Our own drawings up to here were all asked for at max, except Gemini 4
-- Carbon's, whose highest setting is high.
UPDATE entries
SET effort = CASE model_id WHEN 'gemini-4-carbon' THEN 'high' ELSE 'max' END
WHERE source = 'house' AND status = 'live' AND effort IS NULL;

-- A Launch pad drawing's run log says what the page sent (worker/invite.js
-- runLog). A drawing that was pasted in or came from an X post has no record
-- of it, and stays null.
UPDATE entries
SET effort = NULLIF(LOWER(TRIM(json_extract(launch, '$.effort'))), '')
WHERE effort IS NULL AND launch IS NOT NULL AND json_valid(launch)
  AND LOWER(TRIM(json_extract(launch, '$.effort'))) NOT GLOB '*[^a-z0-9 ._-]*';
