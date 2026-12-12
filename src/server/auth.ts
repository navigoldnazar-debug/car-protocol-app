import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { one, q } from './db.js';
import { config } from './config.js';

export interface User { id: number; username: string; name: string; role: 'manager' | 'worker'; branch: 'CZ' | 'PL' | null }

declare module 'fastify' {
  interface FastifyRequest { user?: User }
}

const COOKIE = 'cp_session';
const SESSION_DAYS = 30;

export const hashPassword = (p: string) => bcrypt.hash(p, 10);
export const checkPassword = (p: string, h: string) => bcrypt.compare(p, h);

export async function createSession(reply: FastifyReply, userId: number): Promise<void> {
  const token = crypto.randomBytes(32).toString('hex');
  await q(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`, [token, userId]);
  reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: SESSION_DAYS * 86400,
  });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const t = req.cookies[COOKIE];
  if (t) await q('DELETE FROM sessions WHERE token = $1', [t]);
  reply.clearCookie(COOKIE, { path: '/' });
}

export async function loadUser(req: FastifyRequest): Promise<void> {
  const t = req.cookies[COOKIE];
  if (!t) return;
  const u = await one<User>(
    `SELECT u.id, u.username, u.name, u.role, u.branch FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = $1 AND s.expires_at > now() AND u.active`, [t]);
  if (u) req.user = u;
}

export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
}

export async function requireManager(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
  if (req.user.role !== 'manager') return reply.code(403).send({ error: 'forbidden' });
}
