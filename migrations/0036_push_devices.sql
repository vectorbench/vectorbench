-- Devices the owner turned notifications on for in /dash (worker/push.js):
-- each held reply draft is pushed to them, with a tap that opens X's composer.
CREATE TABLE push_devices (
  endpoint   TEXT PRIMARY KEY,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  agent      TEXT,
  created_at TEXT NOT NULL
);
