import { Router } from 'express';
import { z } from 'zod';
import prisma from '../prisma';
import { S3Destination, sealConfig, openConfig } from './destinations/s3';
import { runBackup } from './runner';
import { computeNextRun } from './scheduler';
import { encrypt } from '../security/simple-encryption';

import { scrypt, randomBytes, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
const scryptP = promisify(scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>;

const router = Router();
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)));

const destSchema = z.object({
  type: z.enum(['backblaze', 's3']),
  name: z.string().min(1),
  endpoint: z.string().url().optional(),
  region: z.string().min(1),
  bucket: z.string().min(1),
  keyId: z.string().min(1),
  appKey: z.string().min(1),
  prefix: z.string().optional(),
});

router.get('/destinations', async (_req, res) => {
  const rows = await prisma.storageProvider.findMany({ orderBy: { id: 'asc' } });
  res.json(rows.map((r) => {
    let safe: any = {};
    try { const c = openConfig(r.config); safe = { endpoint: c.endpoint, region: c.region, bucket: c.bucket, prefix: c.prefix }; } catch { /* legacy config */ }
    return { id: r.id, type: r.type, name: r.name, enabled: r.enabled, ...safe };
  }));
});

router.post('/destinations', async (req, res) => {
  const p = destSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  const { type, name, ...cfg } = p.data;
  const test = await new S3Destination(cfg).test();
  if (!test.ok) return res.status(400).json({ error: `Destination test failed: ${test.message}` });
  const row = await prisma.storageProvider.create({ data: { type, name, config: sealConfig(cfg), enabled: true } });
  res.json({ id: row.id, name: row.name, type: row.type, test: test.message });
});

router.post('/destinations/:id/test', async (req, res) => {
  const row = await prisma.storageProvider.findUnique({ where: { id: Number(req.params.id) } });
  if (!row) return res.status(404).json({ error: 'not found' });
  res.json(await new S3Destination(openConfig(row.config)).test());
});

const schedSchema = z.object({
  siteId: z.number().int(), storageProviderId: z.number().int(),
  frequency: z.enum(['hourly', 'daily', 'weekly', 'monthly']).default('daily'),
  dayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
  hourOfDay: z.number().int().min(0).max(23).default(2),
  minuteOfHour: z.number().int().min(0).max(59).default(0),
  retentionCount: z.number().int().positive().nullable().optional(),
});

const agentSchema = z.object({
  agent: z.enum(['wp-plugin', 'ssh']),
  config: z.object({
    host: z.string(), port: z.number().int().optional(), user: z.string(), privateKey: z.string(),
    jobs: z.array(z.object({ name: z.string(), cmd: z.string() })).min(1),
  }).optional(),
});

router.put('/sites/:id/agent', async (req, res) => {
  const p = agentSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  const row = await prisma.site.update({
    where: { id: Number(req.params.id) },
    data: { agent: p.data.agent, agentConfig: p.data.config ? encrypt(JSON.stringify(p.data.config)) : null },
  });
  res.json({ id: row.id, agent: row.agent });
});

router.get('/schedules', async (_req, res) => res.json(json(await prisma.backupSchedule.findMany({ orderBy: { id: 'asc' } }))));

router.post('/schedules', async (req, res) => {
  const p = schedSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  const d = p.data;
  const row = await prisma.backupSchedule.create({
    data: { ...d, dayOfWeek: d.dayOfWeek ?? null, retentionCount: d.retentionCount ?? null,
      nextRun: computeNextRun({ frequency: d.frequency, dayOfWeek: d.dayOfWeek ?? null, hourOfDay: d.hourOfDay, minuteOfHour: d.minuteOfHour }) },
  });
  res.json(json(row));
});

router.post('/runs', async (req, res) => {
  const p = z.object({ siteId: z.number().int(), providerId: z.number().int() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.flatten() });
  try { res.json({ runId: await runBackup(p.data.siteId, p.data.providerId) }); }
  catch (e: any) { res.status(409).json({ error: e.message }); }
});

router.get('/runs', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  res.json(json(await prisma.backup.findMany({ orderBy: { id: 'desc' }, take: limit })));
});

/** Freshness: latest verified backup per site; stale if older than 36h. */
router.get('/status', async (_req, res) => {
  const sites = await prisma.site.findMany();
  const out = [];
  for (const s of sites) {
    const last = await prisma.backup.findFirst({ where: { siteId: s.id, status: 'completed', verifiedAt: { not: null } }, orderBy: { id: 'desc' } });
    const ageH = last?.completedAt ? (Date.now() - last.completedAt.getTime()) / 3600_000 : null;
    out.push({ siteId: s.id, name: s.name, agent: s.agent, lastVerified: last?.completedAt ?? null,
      ageHours: ageH === null ? null : Math.round(ageH * 10) / 10, state: ageH === null ? 'never' : ageH > 36 ? 'stale' : 'ok' });
  }
  res.json(out);
});

/** Change password for the logged-in user (session only; API keys cannot). */
router.post('/password', async (req, res) => {
  const p = z.object({ current: z.string().min(1), next: z.string().min(12).max(200) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'New password must be at least 12 characters' });
  const username = (req.session as any)?.user?.username;
  if (!username) return res.status(401).json({ error: 'Log in with a password session to change it' });
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user) return res.status(404).json({ error: 'User not found' });
  const [h, salt] = user.password.split('.');
  const ok = timingSafeEqual(Buffer.from(h, 'hex'), await scryptP(p.data.current, salt, 64));
  if (!ok) return res.status(403).json({ error: 'Current password is wrong' });
  const ns = randomBytes(16).toString('hex');
  const nh = (await scryptP(p.data.next, ns, 64)).toString('hex');
  await prisma.user.update({ where: { id: user.id }, data: { password: `${nh}.${ns}` } });
  res.json({ ok: true });
});

export default router;
