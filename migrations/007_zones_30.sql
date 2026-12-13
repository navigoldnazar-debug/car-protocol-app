-- Nazar 2026-12-13: seats and doors from inside are photographed one by one → 30 zones
ALTER TABLE photos DROP CONSTRAINT IF EXISTS photos_zone_check;
ALTER TABLE photos ADD CONSTRAINT photos_zone_check CHECK (zone BETWEEN 1 AND 30);
ALTER TABLE damages DROP CONSTRAINT IF EXISTS damages_zone_check;
ALTER TABLE damages ADD CONSTRAINT damages_zone_check CHECK (zone BETWEEN 1 AND 30);
