import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// DATE columns come back as plain 'YYYY-MM-DD' strings, not JS Dates.
pg.types.setTypeParser(1082, (v) => v);

const needsSsl = /sslmode=require/.test(config.databaseUrl);
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
});

export async function q<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query<T>(text, params);
  return r.rows;
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function migrate(dir: string): Promise<void> {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const done = new Set((await q<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    await tx(async (c) => {
      await c.query(sql);
      await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
    });
    console.log(`migration applied: ${f}`);
  }
}

export async function getSetting(key: string): Promise<string | null> {
  const r = await one<{ value: string }>('SELECT value FROM settings WHERE key = $1', [key]);
  return r?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
}

export async function logEvent(protocolId: string | null, userId: number | null, action: string, details?: unknown): Promise<void> {
  await q('INSERT INTO events (protocol_id, user_id, action, details) VALUES ($1, $2, $3, $4)', [
    protocolId, userId, action, details === undefined ? null : JSON.stringify(details),
  ]);
}
