-- A Claude Code session working on a row of the /dash to-do, shown there the
-- way the Claude app shows a session: working on it, waiting for the owner to
-- approve a send or a submit, or asking him a question. Null when no session
-- has the row. Sessions set it with `npm run todo` (scripts/todo.mjs); the owner
-- answers in the session itself.
ALTER TABLE outreach ADD COLUMN agent TEXT CHECK (agent IS NULL OR agent IN ('working', 'approval', 'question'));
ALTER TABLE outreach ADD COLUMN agent_ask TEXT;      -- what it needs from the owner: the question, or what it would send, and where
ALTER TABLE outreach ADD COLUMN agent_session TEXT;  -- the session's name in the Claude app
ALTER TABLE outreach ADD COLUMN agent_at TEXT;       -- when the state last changed
