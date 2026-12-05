-- The color criterion's id, spelled the American way like the rest of the
-- site: judgments stored under the old British id move to the new one.
UPDATE criteria_votes SET criterion = 'color' WHERE criterion = 'colour';
