import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import type { FastifyInstance } from 'fastify';
import { pool, q, tx, getSetting, setSetting, logEvent } from './db.js';
import { storage } from './storage.js';
import { requireManager } from './auth.js';
import { mailConfigured } from './mail.js';
import { aiConfigured } from './ai.js';
import { config } from './config.js';

// Tables in dependency order. Sessions are not backed up.
const TABLES = ['users', 'protocols', 'photos', 'damages', 'events', 'settings'] as const;

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((res, rej) => yauzl.open(file, { lazyEntries: true }, (e, z) => (e ? rej(e) : res(z!))));
}

function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  return new Promise((res, rej) => zip.openReadStream(entry, (e, s) => {
    if (e) return rej(e);
    const chunks: Buffer[] = [];
    s!.on('data', (c) => chunks.push(c));
    s!.on('end', () => res(Buffer.concat(chunks)));
    s!.on('error', rej);
  }));
}

export async function adminRoutes(app: FastifyInstance) {
  app.get('/api/admin/health', { preHandler: requireManager }, async () => {
    const check = async (fn: () => Promise<unknown>) => {
      const t = Date.now();
      try { await fn(); return { ok: true, ms: Date.now() - t }; } catch (e: any) { return { ok: false, error: String(e?.message || e).slice(0, 200) }; }
    };
    return {
      server: { ok: true, uptime: Math.round(process.uptime()), version: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || 'dev' },
      db: await check(() => pool.query('SELECT 1')),
      storage: await check(() => storage.check()),
      storageType: config.storage,
      mail: { ok: mailConfigured(), provider: config.mailProvider },
      ai: { ok: aiConfigured() },
      lastBackup: await getSetting('last_backup_at'),
    };
  });

  // Full backup: ZIP with data.json (all tables) + every photo file.
  app.get('/api/admin/backup', { preHandler: requireManager }, async (req, reply) => {
    const data: Record<string, unknown[]> = {};
    for (const t of TABLES) data[t] = await q(`SELECT * FROM ${t}`);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const zip = new ZipArchive({ zlib: { level: 1 } });
    reply.header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="car-protocol-backup-${stamp}.zip"`);
    zip.append(JSON.stringify({ format: 1, createdAt: new Date().toISOString(), tables: data }), { name: 'data.json' });
    const photos = data.photos as { key_full: string; key_thumb: string }[];
    (async () => {
      for (const ph of photos) {
        for (const key of [ph.key_full, ph.key_thumb]) {
          try { zip.append(await storage.get(key), { name: `files/${key}` }); } catch { /* missing file: skipped */ }
        }
      }
      await zip.finalize();
      await setSetting('last_backup_at', new Date().toISOString());
      await logEvent(null, req.user!.id, 'backup', { photos: photos.length });
    })().catch((e) => { req.log.error(e); zip.abort(); });
    return reply.send(zip);
  });

  // Restore from a backup ZIP. Replaces ALL current data.
  app.post('/api/admin/restore', { preHandler: requireManager }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: 20 * 1024 * 1024 * 1024 } });
    if (!file) return reply.code(400).send({ error: 'no_file' });
    const tmp = path.join(os.tmpdir(), `restore-${Date.now()}.zip`);
    await pipeline(file.file, fs.createWriteStream(tmp));
    try {
      const zip = await openZip(tmp);
      let data: any = null;
      let files = 0;
      await new Promise<void>((res, rej) => {
        zip.on('entry', async (entry: yauzl.Entry) => {
          try {
            if (entry.fileName === 'data.json') data = JSON.parse((await readEntry(zip, entry)).toString('utf8'));
            else if (entry.fileName.startsWith('files/') && !entry.fileName.endsWith('/')) {
              const key = entry.fileName.slice('files/'.length);
              if (!key.includes('..')) { await storage.put(key, await readEntry(zip, entry), 'image/jpeg'); files++; }
            }
            zip.readEntry();
          } catch (e) { rej(e); }
        });
        zip.on('end', () => res());
        zip.on('error', rej);
        zip.readEntry();
      });
      zip.close();
      if (!data?.tables?.users?.length) return reply.code(400).send({ error: 'bad_backup' });

      await tx(async (c) => {
        await c.query(`TRUNCATE sessions, events, damages, photos, protocols, settings, users RESTART IDENTITY CASCADE`);
        for (const t of TABLES) {
          for (const row of data.tables[t] ?? []) {
            const cols = Object.keys(row);
            const vals = cols.map((k) => (row[k] !== null && typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k]));
            await c.query(`INSERT INTO ${t} (${cols.map((k) => `"${k.replace(/"/g, '')}"`).join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`, vals);
          }
        }
        await c.query(`SELECT setval(pg_get_serial_sequence('users','id'), GREATEST((SELECT max(id) FROM users), 1))`);
        await c.query(`SELECT setval(pg_get_serial_sequence('events','id'), GREATEST((SELECT COALESCE(max(id),0) FROM events), 1))`);
      });
      return { ok: true, files, protocols: data.tables.protocols?.length ?? 0 };
    } finally {
      fs.rm(tmp, { force: true }, () => {});
    }
  });
}
