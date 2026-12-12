-- one optional photo of the accessories per side (kind 'acc', zone 1)
ALTER TABLE photos DROP CONSTRAINT IF EXISTS photos_kind_check;
ALTER TABLE photos ADD CONSTRAINT photos_kind_check CHECK (kind IN ('main', 'close', 'acc'));
