-- Whether a drawing moves: SMIL animation (<animate>, <animateTransform>,
-- <animateMotion>, <set>) or CSS @keyframes. The arena keeps animated and
-- still drawings apart on prompts where motion alone has been winning votes
-- (worker/deal.js), and reading this flag is far cheaper than searching every
-- drawing's markup each time the pool is loaded. The triggers keep it right
-- however a drawing is entered or changed.
ALTER TABLE entries ADD COLUMN animated INTEGER NOT NULL DEFAULT 0;

UPDATE entries SET animated = 1
WHERE svg LIKE '%<animate%' OR svg LIKE '%<set %' OR svg LIKE '%@keyframes%';

CREATE TRIGGER entries_animated_insert AFTER INSERT ON entries
BEGIN
  UPDATE entries SET animated = (NEW.svg LIKE '%<animate%' OR NEW.svg LIKE '%<set %' OR NEW.svg LIKE '%@keyframes%')
  WHERE id = NEW.id;
END;

CREATE TRIGGER entries_animated_update AFTER UPDATE OF svg ON entries
BEGIN
  UPDATE entries SET animated = (NEW.svg LIKE '%<animate%' OR NEW.svg LIKE '%<set %' OR NEW.svg LIKE '%@keyframes%')
  WHERE id = NEW.id;
END;
