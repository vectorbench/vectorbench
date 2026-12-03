-- First-party page-view counts: how many times each page was opened per day
-- and which site sent the visitor. No cookie, no visitor id, no address.
CREATE TABLE page_views (
  day TEXT NOT NULL,                   -- YYYY-MM-DD, UTC
  path TEXT NOT NULL,                  -- one of the site's own routes, or 'other'
  referrer TEXT NOT NULL DEFAULT '',   -- the referring site's hostname; '' for direct or internal
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, referrer)
) WITHOUT ROWID;
