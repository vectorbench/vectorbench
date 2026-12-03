-- "Keep private" on the Launch pad. A private drawing is never entered on
-- its own: it waits here until the person who made it says it may be hosted
-- (then it becomes a pending entry) or deletes it, and is deleted unanswered
-- after the private hold window (worker/index.js).
ALTER TABLE launches ADD COLUMN private INTEGER NOT NULL DEFAULT 0;

CREATE INDEX launches_private ON launches (private, invite_id, created_at);

-- Where to ask for that permission, and when we last did. An email address
-- is asked automatically; an X or Discord name is asked by hand
-- (`npm run arena -- asks`).
ALTER TABLE invites ADD COLUMN email TEXT;
ALTER TABLE invites ADD COLUMN asked_at TEXT;
ALTER TABLE invites ADD COLUMN asked_via TEXT;       -- 'email' | 'dm'

-- Opens /permit for this person's private drawings: the link we send them.
-- Not the invite code, so a forwarded link can't generate anything.
ALTER TABLE invites ADD COLUMN permit_token TEXT;

CREATE UNIQUE INDEX invites_permit ON invites (permit_token);
