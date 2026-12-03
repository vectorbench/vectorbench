-- A model that hasn't been released yet: its name carries a "Pre-release
-- model" note wherever it's shown. And a second place a drawing's sender can
-- be found, for someone credited on both X and Discord: JSON
-- {"platform": "x" | "discord", "handle": "...", "userId": "..."}, shown
-- after the first credit.
ALTER TABLE models ADD COLUMN prerelease INTEGER NOT NULL DEFAULT 0;
ALTER TABLE entries ADD COLUMN credit_also TEXT;
