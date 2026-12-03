-- The Battle Room looks up the last few pairs it dealt each visitor.
CREATE INDEX matchups_voter ON matchups (voter_id, created_at);
