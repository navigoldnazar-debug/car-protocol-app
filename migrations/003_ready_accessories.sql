-- 'ready' = all 24 photos taken in advance, car waits for the client (keys + papers only).
ALTER TABLE protocols DROP CONSTRAINT IF EXISTS protocols_status_check;
ALTER TABLE protocols ADD CONSTRAINT protocols_status_check CHECK (status IN ('draft', 'saved', 'ready', 'out', 'review', 'closed'));
-- accessories handed over (keys from src/shared/accessories.ts), free note, and which came back
ALTER TABLE protocols ADD COLUMN IF NOT EXISTS accessories JSONB NOT NULL DEFAULT '[]';
ALTER TABLE protocols ADD COLUMN IF NOT EXISTS acc_note TEXT NOT NULL DEFAULT '';
ALTER TABLE protocols ADD COLUMN IF NOT EXISTS acc_ret JSONB;
