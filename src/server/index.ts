import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  await migrate(path.join(root, 'migrations'));

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, bodyLimit: 2 * 1024 * 1024, trustProxy: true });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 4 } });
  app.addHook('onRequest', async (req) => { if (req.url.startsWith('/api/')) await loadUser(req); });
  app.get('/healthz', async () => ({ ok: true }));
  await app.register(routes);
  await app.register(adminRoutes);

  await app.register(fastifyStatic, {
    root: path.join(root, 'public'),
    setHeaders(res: any, p: string) {
      res.header('Cache-Control', p.endsWith('index.html') || p.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600');
    },
  });
  // single-page app: unknown non-API paths serve index.html
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
    return reply.sendFile('index.html');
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
