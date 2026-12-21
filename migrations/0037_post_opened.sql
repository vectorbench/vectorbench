-- When the owner first opened a held draft in X's composer (the card's Open on X, or the
-- phone notification). Opening no longer counts as posting: the card's Sent does that.
ALTER TABLE x_posts ADD COLUMN opened_at TEXT;
