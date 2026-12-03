-- Partners no longer register an agent harness or a full setup: they say
-- which model drew a set, at what reasoning setting and, if they like, what
-- they ran it with (worker/partner.js readSet). What older setups recorded
-- is kept in `params`, as "madeWith", before its columns go.
UPDATE partner_setups
   SET params = json_set(CASE WHEN json_valid(params) THEN params ELSE '{}' END, '$.madeWith', trim(harness || ' ' || harness_version));

ALTER TABLE partner_setups DROP COLUMN harness;
ALTER TABLE partner_setups DROP COLUMN harness_version;

-- What an applicant said they'd run is in `setup`, in their own words.
ALTER TABLE partners DROP COLUMN harnesses;
