-- Return analysis must be done (by AI or by a person) before the return can be finished and sent.
ALTER TABLE protocols ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ;
ALTER TABLE protocols ADD COLUMN IF NOT EXISTS checked_by INTEGER REFERENCES users(id);
ALTER TABLE protocols ADD COLUMN IF NOT EXISTS check_kind TEXT CHECK (check_kind IN ('ai', 'manual'));
