import { fuelOf } from '../shared/fuel.js';
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { q, one, tx, logEvent } from './db.js';
import { storage } from './storage.js';
import { checkPassword, createSession, destroySession, hashPassword, requireUser, requireManager } from './auth.js';
import { buildPdf, pdfLangForBranch } from './pdf.js';
import { sendMail, mailConfigured } from './mail.js';
import { aiCompare, aiConfigured } from './ai.js';
import { ZONE_COUNT, LANGS, type Lang } from '../shared/zones.js';
import { ACC_KEYS } from '../shared/accessories.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const dateOrNull = (v: unknown) => (typeof v === 'string' && DATE.test(v) ? v : null);
const branchOf = (v: unknown) => (v === 'PL' ? 'PL' : 'CZ');
// A worker tied to a branch always works in that branch, whatever the phone asks for.
const branchFor = (req: FastifyRequest, v: unknown) => req.user?.branch || branchOf(v);
const accOf = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((k) => typeof k === 'string' && ACC_KEYS.includes(k)))] : []);
const branchOrNull = (v: unknown) => (v === 'CZ' || v === 'PL' ? v : null);
const langOf = (v: unknown): Lang => (LANGS.includes(v as Lang) ? (v as Lang) : 'cs');
const sigOf = (v: unknown) => (typeof v === 'string' && v.startsWith('data:image/png;base64,') && v.length < 400_000 ? v : null);

interface DamageIn { zone: number; note: string }
function damagesOf(v: unknown): DamageIn[] {
  if (!Array.isArray(v)) return [];
  const out: DamageIn[] = [];
  for (const d of v) {
    const zone = Number((d as any)?.zone);
    if (Number.isInteger(zone) && zone >= 1 && zone <= ZONE_COUNT && !out.some((x) => x.zone === zone)) {
      out.push({ zone, note: str((d as any)?.note, 500) });
    }
  }
  return out;
}

async function countMain(protocolId: string, side: 'out' | 'ret'): Promise<number> {
  const r = await one<{ n: string }>(`SELECT count(*) AS n FROM photos WHERE protocol_id = $1 AND side = $2 AND kind = 'main'`, [protocolId, side]);
  return Number(r?.n ?? 0);
}

async function saveDamages(protocolId: string, side: 'out' | 'ret', list: DamageIn[], userId: number) {
  await tx(async (c) => {
    await c.query('DELETE FROM damages WHERE protocol_id = $1 AND side = $2', [protocolId, side]);
    for (const d of list) {
      await c.query('INSERT INTO damages (protocol_id, side, zone, note, updated_by) VALUES ($1, $2, $3, $4, $5)', [protocolId, side, d.zone, d.note, userId]);
    }
  });
  // close-ups of zones that are no longer marked as damaged are removed
  const stale = await q<{ id: string; key_full: string; key_thumb: string }>(
    `DELETE FROM photos WHERE protocol_id = $1 AND side = $2 AND kind = 'close' AND NOT (zone = ANY($3::int[])) RETURNING id, key_full, key_thumb`,
    [protocolId, side, list.map((d) => d.zone)]);
  for (const s of stale) { await storage.del(s.key_full).catch(() => {}); await storage.del(s.key_thumb).catch(() => {}); }
}

async function mailProtocol(protocolId: string, kind: 'out' | 'ret'): Promise<{ sent: boolean; mailError?: string }> {
  const p = await one('SELECT * FROM protocols WHERE id = $1', [protocolId]);
  if (!p?.email || !EMAIL.test(p.email)) return { sent: false, mailError: 'no_email' };
  if (!mailConfigured()) return { sent: false, mailError: 'mail_not_configured' };
  const lang = pdfLangForBranch(p.branch);
  try {
    const pdf = await buildPdf(protocolId, kind, lang);
    const subj = {
      cs: kind === 'out' ? `Předávací protokol ${p.contract} · ${p.plate}` : `Protokol o vrácení ${p.contract} · ${p.plate}`,
      pl: kind === 'out' ? `Protokół wydania ${p.contract} · ${p.plate}` : `Protokół zwrotu ${p.contract} · ${p.plate}`,
    }[lang as 'cs' | 'pl'];
    const text = {
      cs: 'Dobrý den,\n\nv příloze posíláme protokol k Vašemu pronájmu vozidla.\n\nS pozdravem',
      pl: 'Dzień dobry,\n\nw załączniku przesyłamy protokół dotyczący wynajmu pojazdu.\n\nPozdrawiamy',
    }[lang as 'cs' | 'pl'];
    await sendMail({
      to: p.email, subject: subj, text: `${text}\n${process.env.COMPANY_NAME || ''}`.trim(),
      attachments: [{ filename: `${kind === 'out' ? 'protocol' : 'return'}-${(p.contract || p.plate || 'car').replace(/[^\w-]+/g, '_')}.pdf`, content: pdf }],
    });
    await q(`UPDATE protocols SET ${kind === 'out' ? 'sent_out_at' : 'sent_ret_at'} = now() WHERE id = $1`, [protocolId]);
    return { sent: true };
  } catch (e: any) {
    console.error('mail failed', e);
    return { sent: false, mailError: String(e?.message || e).slice(0, 200) };
  }
}

export async function routes(app: FastifyInstance) {
  // Branch separation: a worker tied to a branch can't open or change the other branch's protocols.
  app.addHook('preHandler', async (req, reply) => {
    const b = req.user?.branch;
    const id = (req.params as any)?.id;
    if (!b || !id || !req.routeOptions.url?.startsWith('/api/protocols/:id') || !UUID.test(id)) return;
    const p = await one<{ branch: string }>('SELECT branch FROM protocols WHERE id = $1', [id]);
    if (p && p.branch !== b) return reply.code(403).send({ error: 'other_branch' });
  });

  // ---------- first run / login ----------
  app.get('/api/setup', async () => {
    const r = await one<{ n: string }>('SELECT count(*) AS n FROM users');
    return { needsSetup: Number(r?.n) === 0 };
  });

  app.post('/api/setup', async (req, reply) => {
    const b = req.body as any;
    const username = str(b?.username, 60).toLowerCase();
    const name = str(b?.name, 80) || username;
    const password = typeof b?.password === 'string' ? b.password : '';
    if (!username || password.length < 6) return reply.code(400).send({ error: 'invalid' });
    const hash = await hashPassword(password);
    const u = await tx(async (c) => {
      await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
      const n = await c.query('SELECT count(*) AS n FROM users');
      if (Number(n.rows[0].n) > 0) return null;
      const r = await c.query(`INSERT INTO users (username, name, password_hash, role) VALUES ($1, $2, $3, 'manager') RETURNING id`, [username, name, hash]);
      return r.rows[0] as { id: number };
    });
    if (!u) return reply.code(409).send({ error: 'already_set_up' });
    await createSession(reply, u.id);
    await logEvent(null, u.id, 'setup');
    return { ok: true };
  });

  app.post('/api/login', async (req, reply) => {
    const b = req.body as any;
    const u = await one('SELECT id, password_hash FROM users WHERE username = $1 AND active', [str(b?.username, 60).toLowerCase()]);
    if (!u || !(await checkPassword(String(b?.password ?? ''), u.password_hash))) {
      await new Promise((r) => setTimeout(r, 400));
      return reply.code(401).send({ error: 'bad_login' });
    }
    await createSession(reply, u.id);
    return { ok: true };
  });

  app.post('/api/logout', async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  app.get('/api/me', { preHandler: requireUser }, async (req) => ({ user: req.user, ai: aiConfigured(), mail: mailConfigured() }));

  // ---------- home ----------
  app.get('/api/summary', { preHandler: requireUser }, async (req) => {
    const branch = branchFor(req, (req.query as any).branch);
    const counts = await q<{ status: string; n: string }>(`SELECT status, count(*) AS n FROM protocols WHERE branch = $1 AND status <> 'draft' GROUP BY status`, [branch]);
    const review = await q(`SELECT id, plate, contract FROM protocols WHERE branch = $1 AND status = 'review' ORDER BY updated_at DESC LIMIT 50`, [branch]);
    const overdue = await q(`SELECT id, plate, contract, date_back FROM protocols WHERE branch = $1 AND status = 'out' AND date_back < current_date ORDER BY date_back LIMIT 50`, [branch]);
    const c: Record<string, number> = { saved: 0, ready: 0, out: 0, review: 0, closed: 0 };
    for (const r of counts) c[r.status] = Number(r.n);
    return { counts: c, review, overdue };
  });

  app.get('/api/protocols', { preHandler: requireUser }, async (req) => {
    const qs = req.query as any;
    const branch = branchFor(req, qs.branch);
    const limit = Math.min(Math.max(Number(qs.limit) || 20, 1), 100);
    const offset = Math.max(Number(qs.offset) || 0, 0);
    const where: string[] = ['p.branch = $1', `p.status <> 'draft'`];
    const params: unknown[] = [branch];
    const statuses = String(qs.status || '').split(',').filter((s) => ['saved', 'ready', 'out', 'review', 'closed'].includes(s));
    if (statuses.length) { params.push(statuses); where.push(`p.status = ANY($${params.length})`); }
    const search = str(qs.q, 60).toUpperCase().replace(/\s+/g, '');
    if (search) {
      params.push(`%${search}%`);
      where.push(`(replace(upper(p.plate), ' ', '') LIKE $${params.length} OR replace(upper(p.contract), ' ', '') LIKE $${params.length})`);
    }
    params.push(limit + 1, offset);
    const rows = await q(
      `SELECT p.id, p.status, p.plate, p.contract, p.date_out, p.date_back, p.updated_at, p.handed_at, p.returned_at,
              (SELECT count(*) FROM photos ph WHERE ph.protocol_id = p.id AND ph.side = 'out' AND ph.kind = 'main')::int AS photos_out,
              (SELECT count(*) FROM photos ph WHERE ph.protocol_id = p.id AND ph.side = 'ret' AND ph.kind = 'main')::int AS photos_ret,
              (SELECT ph.id FROM photos ph WHERE ph.protocol_id = p.id AND ph.side = 'out' AND ph.kind = 'main' ORDER BY ph.zone LIMIT 1) AS thumb,
              CASE WHEN p.checking_at > now() - interval '2 hours' THEN cu.name END AS checking_name,
              uu.name AS updated_name
       FROM protocols p
       LEFT JOIN users cu ON cu.id = p.checking_by
       LEFT JOIN users uu ON uu.id = p.updated_by
       WHERE ${where.join(' AND ')}
       ORDER BY p.updated_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows.slice(0, limit), more: rows.length > limit };
  });

  app.get('/api/protocols/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const p = await one(
      `SELECT p.*, cu.name AS created_name, uu.name AS updated_name, (SELECT name FROM users WHERE id = p.checked_by) AS checked_name,
              CASE WHEN p.checking_at > now() - interval '2 hours' THEN chk.name END AS checking_name
       FROM protocols p LEFT JOIN users cu ON cu.id = p.created_by LEFT JOIN users uu ON uu.id = p.updated_by
       LEFT JOIN users chk ON chk.id = p.checking_by WHERE p.id = $1`, [id]);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    const photos = await q(`SELECT id, side, zone, kind FROM photos WHERE protocol_id = $1`, [id]);
    const damages = await q(`SELECT side, zone, note FROM damages WHERE protocol_id = $1`, [id]);
    return { protocol: p, photos, damages };
  });

  // Upload one photo (already compressed on the phone): fields side, zone, kind, branch + files full, thumb
  app.post('/api/protocols/:id/photos', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const fields: Record<string, string> = {};
    const files: Record<string, Buffer> = {};
    for await (const part of req.parts()) {
      if (part.type === 'file') files[part.fieldname] = await part.toBuffer();
      else fields[part.fieldname] = String(part.value);
    }
    const side = fields.side === 'ret' ? 'ret' : 'out';
    const kind = fields.kind === 'close' ? 'close' : fields.kind === 'acc' ? 'acc' : 'main';
    const zone = Number(fields.zone);
    if (!Number.isInteger(zone) || zone < 1 || zone > ZONE_COUNT || !files.full || !files.thumb) return reply.code(400).send({ error: 'invalid' });
    const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
    if (!isJpeg(files.full) || !isJpeg(files.thumb)) return reply.code(400).send({ error: 'not_jpeg' });

    const userId = req.user!.id;
    if (side === 'out') {
      await q(`INSERT INTO protocols (id, branch, status, created_by, updated_by) VALUES ($1, $2, 'draft', $3, $3) ON CONFLICT (id) DO NOTHING`,
        [id, branchFor(req, fields.branch), userId]);
    }
    const p = await one('SELECT status FROM protocols WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    if (side === 'out' && ['review', 'closed'].includes(p.status)) return reply.code(409).send({ error: 'locked' });
    if (side === 'ret' && p.status === 'closed') return reply.code(409).send({ error: 'locked' });

    const photoId = crypto.randomUUID();
    const base = `protocols/${id}/${side}-${zone}-${kind}-${photoId}`;
    await Promise.all([storage.put(`${base}.jpg`, files.full, 'image/jpeg'), storage.put(`${base}-t.jpg`, files.thumb, 'image/jpeg')]);
    const old = await one('SELECT key_full, key_thumb FROM photos WHERE protocol_id = $1 AND side = $2 AND zone = $3 AND kind = $4', [id, side, zone, kind]);
    await q(
      `INSERT INTO photos (id, protocol_id, side, zone, kind, key_full, key_thumb, taken_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (protocol_id, side, zone, kind) DO UPDATE SET id = EXCLUDED.id, key_full = EXCLUDED.key_full,
         key_thumb = EXCLUDED.key_thumb, taken_by = EXCLUDED.taken_by, taken_at = now()`,
      [photoId, id, side, zone, kind, `${base}.jpg`, `${base}-t.jpg`, userId]);
    if (old) { storage.del(old.key_full).catch(() => {}); storage.del(old.key_thumb).catch(() => {}); }
    // a new return photo after the analysis means the analysis has to be done again
    if (side === 'ret') await q('UPDATE protocols SET checked_at = NULL, checked_by = NULL, check_kind = NULL WHERE id = $1', [id]);
    await logEvent(id, userId, 'photo', { side, zone, kind });
    return { id: photoId };
  });

  app.get('/api/photos/:id/:size', { preHandler: requireUser }, async (req, reply) => {
    const { id, size } = req.params as any;
    if (!UUID.test(id)) return reply.code(400).send();
    const ph = await one('SELECT key_full, key_thumb FROM photos WHERE id = $1', [id]);
    if (!ph) return reply.code(404).send();
    const buf = await storage.get(size === 'thumb' ? ph.key_thumb : ph.key_full);
    reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(buf);
  });

  // Handover save: «Сохранить» (send=false) / «Сохранить и отправить» (send=true)
  app.put('/api/protocols/:id/handover', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body as any;
    const plate = str(b?.plate, 30).toUpperCase();
    const contract = str(b?.contract, 40).toUpperCase();
    const email = str(b?.email, 120);
    if (!plate && !contract) return reply.code(400).send({ error: 'need_plate_or_contract' });
    if (email && !EMAIL.test(email)) return reply.code(400).send({ error: 'bad_email' });
    const userId = req.user!.id;

    const existing = await one('SELECT status, handed_at FROM protocols WHERE id = $1', [id]);
    if (existing && ['review', 'closed'].includes(existing.status)) return reply.code(409).send({ error: 'locked' });
    // Nazar 2026-12-12: nothing is saved until all 24 photos are taken.
    if ((await countMain(id, 'out')) < ZONE_COUNT) return reply.code(409).send({ error: 'photos_missing' });
    await q(
      `INSERT INTO protocols (id, branch, status, created_by, updated_by) VALUES ($1, $2, 'draft', $3, $3) ON CONFLICT (id) DO NOTHING`,
      [id, branchFor(req, b?.branch), userId]);
    await saveDamages(id, 'out', damagesOf(b?.damages), userId);
    const n = await countMain(id, 'out');
    // fewer than 24 photos → «Сохранённые»; 24 photos + «Сохранить» → prepared, waits for the client;
    // 24 photos + «Сохранить и отправить» → handed over. A car already handed over stays handed over.
    const status = n < ZONE_COUNT ? 'saved' : b?.send || existing?.status === 'out' ? 'out' : 'ready';
    await q(
      `UPDATE protocols SET date_out = $2, date_back = $3, plate = $4, contract = $5, email = $6, sig_out = $7,
         status = $8, handed_at = CASE WHEN $8 = 'out' THEN COALESCE(handed_at, now()) ELSE NULL END,
         updated_by = $9, updated_at = now(), accessories = $10, acc_note = $11, fuel_out = $12
       WHERE id = $1`,
      [id, dateOrNull(b?.dateOut), dateOrNull(b?.dateBack), plate, contract, email, sigOf(b?.sig), status, userId,
        JSON.stringify(accOf(b?.accessories)), str(b?.accNote, 300), fuelOf(b?.fuel)]);
    await logEvent(id, userId, status === 'out' ? 'handover' : status === 'ready' ? 'prepared' : 'save', { photos: n, send: !!b?.send });

    let mail: { sent: boolean; mailError?: string } = { sent: false };
    if (b?.send) {
      if (status !== 'out') mail = { sent: false, mailError: 'photos_missing' };
      else mail = await mailProtocol(id, 'out');
      if (mail.sent) await logEvent(id, userId, 'mail_out', { to: email });
    }
    return { status, photos: n, ...mail };
  });

  // Mark "I am checking this one now"
  app.post('/api/protocols/:id/check', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    await q(`UPDATE protocols SET checking_by = $2, checking_at = now() WHERE id = $1 AND status IN ('out', 'review')`, [id, req.user!.id]);
    return { ok: true };
  });

  // Return save: finish=false → «Ждёт проверки», finish=true → «Завершённые» + PDF to customer
  app.put('/api/protocols/:id/return', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body as any;
    const p = await one('SELECT status FROM protocols WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    if (!['out', 'review'].includes(p.status)) return reply.code(409).send({ error: 'wrong_status' });
    if ((await countMain(id, 'ret')) < ZONE_COUNT) return reply.code(409).send({ error: 'photos_missing' });
    // Nazar 2026-12-12: save first, then analysis (AI or by hand), only then finish and send to the client.
    if (b?.finish) {
      const c = await one('SELECT status, checked_at FROM protocols WHERE id = $1', [id]);
      if (c.status !== 'review' || !c.checked_at) return reply.code(409).send({ error: 'analysis_missing' });
    }
    const userId = req.user!.id;
    await saveDamages(id, 'ret', damagesOf(b?.damages), userId);
    const kmNum = Number(String(b?.km ?? '').replace(/\s/g, ''));
    const km = Number.isFinite(kmNum) && String(b?.km ?? '').trim() !== '' ? Math.round(kmNum) : null;
    const status = b?.finish ? 'closed' : 'review';
    await q(
      `UPDATE protocols SET fuel = $2, km = $3, sig_ret = $4, status = $5, acc_ret = $7,
         returned_at = CASE WHEN $5 = 'closed' THEN now() ELSE returned_at END,
         checking_by = CASE WHEN $5 = 'closed' THEN NULL ELSE checking_by END,
         updated_by = $6, updated_at = now() WHERE id = $1`,
      [id, fuelOf(b?.fuel), km, sigOf(b?.sig), status, userId, JSON.stringify(accOf(b?.accRet))]);
    await logEvent(id, userId, b?.finish ? 'return_closed' : 'return_saved');
    let mail: { sent: boolean; mailError?: string } = { sent: false };
    if (b?.finish) {
      mail = await mailProtocol(id, 'ret');
      if (mail.sent) await logEvent(id, userId, 'mail_ret');
    }
    return { status, ...mail };
  });

  // «Проверил сам»: the worker compared the photos by hand
  app.post('/api/protocols/:id/analysis', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const p = await one('SELECT status FROM protocols WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    if (p.status !== 'review') return reply.code(409).send({ error: 'save_first' });
    if ((await countMain(id, 'ret')) < ZONE_COUNT) return reply.code(409).send({ error: 'photos_missing' });
    const r = await one<{ kind: string }>(
      `UPDATE protocols SET checked_at = now(), checked_by = $2, check_kind = CASE WHEN ai_result IS NULL THEN 'manual' ELSE 'ai' END
       WHERE id = $1 RETURNING check_kind AS kind`, [id, req.user!.id]);
    await logEvent(id, req.user!.id, 'analysis_confirmed', { kind: r?.kind });
    return { ok: true, checked_at: new Date().toISOString(), check_kind: r?.kind };
  });

  app.post('/api/protocols/:id/ai', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    if (!aiConfigured()) return reply.code(503).send({ error: 'ai_not_configured' });
    const st = await one('SELECT status FROM protocols WHERE id = $1', [id]);
    if (st?.status !== 'review') return reply.code(409).send({ error: 'save_first' });
    try {
      const r = await aiCompare(id, langOf((req.body as any)?.lang));
      // AI is only a consultation; the worker still confirms the analysis.
      await q(`UPDATE protocols SET ai_result = $2 WHERE id = $1 AND status = 'review'`, [id, JSON.stringify(r)]);
      await logEvent(id, req.user!.id, 'ai');
      return r;
    } catch (e: any) {
      req.log.error(e);
      return reply.code(502).send({ error: 'ai_failed', message: String(e?.message || e).slice(0, 200) });
    }
  });

  app.get('/api/protocols/:id/pdf', { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const qs = req.query as any;
    const p = await one('SELECT branch, contract, plate FROM protocols WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    const kind = qs.kind === 'ret' ? 'ret' : 'out';
    const lang = qs.lang ? langOf(qs.lang) : pdfLangForBranch(p.branch);
    const pdf = await buildPdf(id, kind, lang);
    const name = `${kind === 'out' ? 'protocol' : 'return'}-${(p.contract || p.plate || 'car').replace(/[^\w-]+/g, '_')}.pdf`;
    reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${name}"`);
    return reply.send(pdf);
  });

  // Short, readable PDF links: /pdf/PRG-0001234 (handover) and /pdf/PRG-0001234-return
  // (falls back to the plate when there is no contract number). Login is still required.
  app.get('/pdf/:ref', async (req, reply) => {
    if (!req.user) return reply.redirect('/#/login');
    let ref = String((req.params as any).ref || '').replace(/\.pdf$/i, '').toUpperCase();
    let kind: 'out' | 'ret' = 'out';
    const m = ref.match(/^(.*)-(RETURN|VRACENI|ZWROT)$/);
    if (m) { ref = m[1]; kind = 'ret'; }
    const key = ref.replace(/\s+/g, '');
    const p = await one(
      `SELECT id, branch, contract, plate FROM protocols WHERE status <> 'draft' AND ($2::text IS NULL OR branch = $2) AND
         (replace(upper(contract), ' ', '') = $1 OR (contract = '' AND replace(upper(plate), ' ', '') = $1))
       ORDER BY updated_at DESC LIMIT 1`, [key, req.user.branch]);
    if (!p) return reply.code(404).type('text/plain; charset=utf-8').send('Protocol not found');
    const pdf = await buildPdf(p.id, kind, pdfLangForBranch(p.branch));
    const name = `${(p.contract || p.plate).replace(/[^\w-]+/g, '_')}${kind === 'ret' ? '-return' : ''}.pdf`;
    reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${name}"`);
    return reply.send(pdf);
  });

  // ---------- manager ----------
  app.delete('/api/protocols/:id', { preHandler: requireManager }, async (req, reply) => {
    const id = (req.params as any).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: 'bad_id' });
    const photos = await q('SELECT key_full, key_thumb FROM photos WHERE protocol_id = $1', [id]);
    await q('DELETE FROM protocols WHERE id = $1', [id]);
    for (const ph of photos) { storage.del(ph.key_full).catch(() => {}); storage.del(ph.key_thumb).catch(() => {}); }
    await logEvent(null, req.user!.id, 'protocol_deleted', { id });
    return { ok: true };
  });

  app.get('/api/users', { preHandler: requireManager }, async () => {
    return { users: await q('SELECT id, username, name, role, branch, created_at FROM users WHERE active ORDER BY role, name') };
  });

  app.post('/api/users', { preHandler: requireManager }, async (req, reply) => {
    const b = req.body as any;
    const username = str(b?.username, 60).toLowerCase();
    const name = str(b?.name, 80) || username;
    const password = typeof b?.password === 'string' ? b.password : '';
    const role = b?.role === 'manager' ? 'manager' : 'worker';
    const branch = role === 'manager' ? null : branchOrNull(b?.branch);
    if (!/^[a-z0-9._-]{2,60}$/.test(username) || password.length < 6) return reply.code(400).send({ error: 'invalid' });
    const exists = await one('SELECT id, active FROM users WHERE username = $1', [username]);
    if (exists?.active) return reply.code(409).send({ error: 'exists' });
    const hash = await hashPassword(password);
    if (exists) {
      await q('UPDATE users SET name = $2, password_hash = $3, role = $4, branch = $5, active = TRUE WHERE id = $1', [exists.id, name, hash, role, branch]);
    } else {
      await q('INSERT INTO users (username, name, password_hash, role, branch) VALUES ($1, $2, $3, $4, $5)', [username, name, hash, role, branch]);
    }
    await logEvent(null, req.user!.id, 'user_added', { username });
    return { ok: true };
  });

  app.put('/api/users/:id/branch', { preHandler: requireManager }, async (req) => {
    const id = Number((req.params as any).id);
    await q(`UPDATE users SET branch = $2 WHERE id = $1 AND role = 'worker'`, [id, branchOrNull((req.body as any)?.branch)]);
    await logEvent(null, req.user!.id, 'user_branch', { user: id, branch: (req.body as any)?.branch ?? null });
    return { ok: true };
  });

  app.put('/api/users/:id/password', { preHandler: requireManager }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const password = typeof (req.body as any)?.password === 'string' ? (req.body as any).password : '';
    if (password.length < 6) return reply.code(400).send({ error: 'invalid' });
    await q('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(password)]);
    await q('DELETE FROM sessions WHERE user_id = $1', [id]);
    await logEvent(null, req.user!.id, 'password_reset', { user: id });
    return { ok: true };
  });

  app.delete('/api/users/:id', { preHandler: requireManager }, async (req, reply) => {
    const id = Number((req.params as any).id);
    if (id === req.user!.id) return reply.code(400).send({ error: 'self' });
    // kept in the database (history shows who did what), but can no longer log in
    await q('UPDATE users SET active = FALSE WHERE id = $1', [id]);
    await q('DELETE FROM sessions WHERE user_id = $1', [id]);
    await logEvent(null, req.user!.id, 'user_removed', { user: id });
    return { ok: true };
  });
}

export type { FastifyRequest };
