import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { migrate, q } from './db.js';
import { loadUser } from './auth.js';
import { routes } from './routes.js';
import { adminRoutes } from './admin.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Add a PostgreSQL database and set DATABASE_URL (see README).');
  }
  // the database may start a few seconds after the app on first deploy: retry for ~1 minute
  for (let attempt = 1; ; attempt++) {
    try { await migrate(path.join(root, 'migrations')); break; }
    catch (e: any) {
      console.error(`database not reachable (attempt ${attempt}): ${e?.message || e}`);
      if (attempt >= 12) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, bodyLimit: 2 * 1024 * 1024, trustProxy: true });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 4 } });
  app.addHook('onRequest', async (req) => { if (req.url.startsWith('/api/') || req.url.startsWith('/pdf/')) await loadUser(req); });
  const version = (process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7) || 'dev';
  app.get('/healthz', async () => ({ ok: true, version }));
  await app.register(routes);
  await app.register(adminRoutes);

  // index.html is never cached and points at app.js / style.css with a content hash,
  // so phones always pick up a new version right after a deploy.
  const pub = path.join(root, 'public');
  const hashOf = (f: string) => { try { return createHash('sha1').update(readFileSync(path.join(pub, f))).digest('hex').slice(0, 10); } catch { return version; } };
  const indexHtml = readFileSync(path.join(pub, 'index.html'), 'utf8')
    .replace('href="/style.css"', `href="/style.css?v=${hashOf('style.css')}"`)
    .replace('src="/app.js"', `src="/app.js?v=${hashOf('app.js')}"`);
  const sendIndex = (reply: any) => reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(indexHtml);
  app.get('/', (_req, reply) => sendIndex(reply));
  app.get('/index.html', (_req, reply) => sendIndex(reply));

  await app.register(fastifyStatic, {
    root: pub,
    index: false,
    setHeaders(res: any, p: string) {
      res.header('Cache-Control', /\.(js|css|webmanifest|map)$/.test(p) ? 'no-cache' : 'public, max-age=86400');
    },
  });
  // single-page app: unknown non-API paths serve index.html
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
    return sendIndex(reply);
  });

  // housekeeping: remove expired sessions
  setInterval(() => {
    q(`DELETE FROM sessions WHERE expires_at < now()`).catch(() => {});
  }, 6 * 3600 * 1000).unref();

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
