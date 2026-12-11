-- Initial schema

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('manager', 'worker')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);

-- One row per rental contract (handover + return).
-- status: draft  = photos started, never saved (hidden)
--         saved  = saved, not all 24 handover photos  -> «Сохранённые»
--         out    = all 24 handover photos, car is out -> «Выданные» / Return
--         review = return started and saved, not finished -> «Ждёт проверки»
--         closed = return finished -> «Завершённые»
CREATE TABLE IF NOT EXISTS protocols (
  id            UUID PRIMARY KEY,
  branch        TEXT NOT NULL CHECK (branch IN ('CZ', 'PL')),
  status        TEXT NOT NULL CHECK (status IN ('draft', 'saved', 'out', 'review', 'closed')),
  date_out      DATE,
  date_back     DATE,
  plate         TEXT NOT NULL DEFAULT '',
  contract      TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  sig_out       TEXT,
  sig_ret       TEXT,
  fuel          TEXT NOT NULL DEFAULT '',
  km            INTEGER,
  ai_result     JSONB,
  checking_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  checking_at   TIMESTAMPTZ,
  handed_at     TIMESTAMPTZ,
  returned_at   TIMESTAMPTZ,
  sent_out_at   TIMESTAMPTZ,
  sent_ret_at   TIMESTAMPTZ,
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS protocols_list_idx ON protocols (branch, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS protocols_plate_idx ON protocols (upper(plate));
CREATE INDEX IF NOT EXISTS protocols_contract_idx ON protocols (upper(contract));

-- Photos. kind: main = the zone photo, close = damage close-up.
CREATE TABLE IF NOT EXISTS photos (
  id           UUID PRIMARY KEY,
  protocol_id  UUID NOT NULL REFERENCES protocols(id) ON DELETE CASCADE,
  side         TEXT NOT NULL CHECK (side IN ('out', 'ret')),
  zone         INTEGER NOT NULL CHECK (zone BETWEEN 1 AND 24),
  kind         TEXT NOT NULL CHECK (kind IN ('main', 'close')),
  key_full     TEXT NOT NULL,
  key_thumb    TEXT NOT NULL,
  taken_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  taken_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (protocol_id, side, zone, kind)
);

-- Damage marks (⚠) with a note, per zone and side.
CREATE TABLE IF NOT EXISTS damages (
  protocol_id  UUID NOT NULL REFERENCES protocols(id) ON DELETE CASCADE,
  side         TEXT NOT NULL CHECK (side IN ('out', 'ret')),
  zone         INTEGER NOT NULL CHECK (zone BETWEEN 1 AND 24),
  note         TEXT NOT NULL DEFAULT '',
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (protocol_id, side, zone)
);

-- Who did what and when.
CREATE TABLE IF NOT EXISTS events (
  id           BIGSERIAL PRIMARY KEY,
  protocol_id  UUID REFERENCES protocols(id) ON DELETE CASCADE,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action       TEXT NOT NULL,
  details      JSONB,
  at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_protocol_idx ON events (protocol_id, at);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
