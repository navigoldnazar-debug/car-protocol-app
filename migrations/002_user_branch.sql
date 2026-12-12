-- A worker can be tied to one branch (CZ or PL); NULL = both branches (managers, or workers who serve both).
ALTER TABLE users ADD COLUMN IF NOT EXISTS branch TEXT CHECK (branch IN ('CZ', 'PL'));
