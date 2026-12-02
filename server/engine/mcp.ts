import { randomBytes } from 'crypto';
import { Router } from 'express';
import prisma from '../prisma';
import { hasValidApiKey } from './apikey';
import { jobsFor, Kind } from './presets';
import { runBackup, destinationFor } from './runner';
import { computeNextRun } from './scheduler';
import { S3Destination, sealConfig } from './destinations/s3';
import { RcloneDestination, sealRclone } from './destinations/rclone';
import { encrypt } from '../security/simple-encryption';

const router = Router();
const j = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)));

const obj = (properties: any, required: string[] = []) => ({ type: 'object', properties, required });
const S = { type: 'string' }, N = { type: 'number' };

const tools: Record<string, { description: string; inputSchema: any; run: (a: any) => Promise<any> }> = {
  status: {
    description: 'Backup freshness per site (ok / stale >36h / never).',
    inputSchema: obj({}),
    run: async () => {
      const out = [];
      for (const s of await prisma.site.findMany({ orderBy: { id: 'asc' } })) {
        const last = await prisma.backup.findFirst({ where: { siteId: s.id, status: 'completed', verifiedAt: { not: null } }, orderBy: { id: 'desc' } });
        const age = last?.completedAt ? (Date.now() - last.completedAt.getTime()) / 3600_000 : null;
        out.push({ siteId: s.id, name: s.name, agent: s.agent, lastVerified: last?.completedAt ?? null, ageHours: age === null ? null : Math.round(age * 10) / 10, state: age === null ? 'never' : age > 36 ? 'stale' : 'ok' });
      }
      return out;
    },
  },
  list_destinations: {
    description: 'List storage destinations (secrets never returned).',
    inputSchema: obj({}),
    run: async () => (await prisma.storageProvider.findMany({ orderBy: { id: 'asc' } })).map((r) => ({ id: r.id, type: r.type, name: r.name, enabled: r.enabled })),
  },
  add_destination: {
    description: 'Add an S3-compatible destination (type backblaze or s3). Tested (write/read/delete) before saving.',
    inputSchema: obj({ type: { enum: ['backblaze', 's3'] }, name: S, endpoint: S, region: S, bucket: S, keyId: S, appKey: S, prefix: S }, ['type', 'name', 'region', 'bucket', 'keyId', 'appKey']),
    run: async ({ type, name, ...cfg }) => {
      const t = await new S3Destination(cfg).test();
      if (!t.ok) throw new Error('Destination test failed: ' + t.message);
      const row = await prisma.storageProvider.create({ data: { type, name, config: sealConfig(cfg), enabled: true } });
      return { id: row.id, test: t.message };
    },
  },
  add_rclone_destination: {
    description: 'Add OneDrive (remoteType onedrive), Google Drive (drive), FTP (ftp), SFTP (sftp), Dropbox (dropbox) etc. options = rclone settings, e.g. onedrive/drive/dropbox: {token:"<json from rclone authorize>"}, ftp: {host,user,pass(obscured via rclone obscure),port}. Tested before saving.',
    inputSchema: obj({ name: S, remoteType: S, options: { type: 'object' }, root: S }, ['name', 'remoteType', 'options']),
    run: async ({ name, remoteType, options, root }) => {
      const cfg = { remoteType, options, root };
      const t = await new RcloneDestination(cfg).test();
      if (!t.ok) throw new Error('Destination test failed: ' + t.message);
      const row = await prisma.storageProvider.create({ data: { type: 'rclone', name, config: sealRclone(cfg), enabled: true } });
      return { id: row.id, test: t.message };
    },
  },
  list_sites: {
    description: 'List enrolled sites/apps.',
    inputSchema: obj({}),
    run: async () => (await prisma.site.findMany({ orderBy: { id: 'asc' } })).map((s) => ({ id: s.id, name: s.name, url: s.url, agent: s.agent, lastBackup: s.lastBackup })),
  },
  add_site: {
    description: 'Enrol a site/app over SSH. kind: wordpress (wp-cli), laravel (.env mysqldump), files. Creates the site, stores encrypted SSH access, optionally schedules a daily backup. The SSH user needs read access to path.',
    inputSchema: obj({ name: S, url: S, kind: { enum: ['wordpress', 'laravel', 'mysql-app', 'files'] }, host: S, port: N, user: S, privateKey: S, path: S, excludes: { type: 'array', items: S }, destinationId: N, hour: N, minute: N, retention: N }, ['name', 'url', 'kind', 'host', 'user', 'privateKey', 'path']),
    run: async (a) => {
      const jobs = jobsFor(a.kind as Kind, a.path, a.excludes || []);
      const site = await prisma.site.create({
        data: { name: a.name, url: a.url, apiKey: randomBytes(16).toString('hex'), agent: 'ssh',
          agentConfig: encrypt(JSON.stringify({ host: a.host, port: a.port, user: a.user, privateKey: a.privateKey, jobs })) },
      });
      let scheduleId: number | null = null;
      if (a.destinationId) {
        const d = { frequency: 'daily', dayOfWeek: null as number | null, hourOfDay: a.hour ?? 3, minuteOfHour: a.minute ?? 15 };
        const sc = await prisma.backupSchedule.create({ data: { siteId: site.id, storageProviderId: a.destinationId, ...d, backupType: 'full', retentionCount: a.retention ?? 14, enabled: true, nextRun: computeNextRun(d) } });
        scheduleId = sc.id;
      }
      return { siteId: site.id, scheduleId, jobs: jobs.map((x) => x.name) };
    },
  },
  run_backup: {
    description: 'Start a backup now. Returns runId; poll list_runs.',
    inputSchema: obj({ siteId: N, destinationId: N }, ['siteId', 'destinationId']),
    run: async (a) => ({ runId: await runBackup(a.siteId, a.destinationId) }),
  },
  list_runs: {
    description: 'Recent backup runs (newest first), with status, size, verifiedAt, error.',
    inputSchema: obj({ limit: N, siteId: N }),
    run: async (a) => (await prisma.backup.findMany({ where: a.siteId ? { siteId: a.siteId } : {}, orderBy: { id: 'desc' }, take: Math.min(a.limit || 20, 100) }))
      .map((b) => ({ id: b.id, siteId: b.siteId, status: b.status, sizeBytes: b.sizeBytes, objectKey: b.objectKey, verifiedAt: b.verifiedAt, completedAt: b.completedAt, error: b.error })),
  },
  restore_info: {
    description: 'List stored objects for a completed run (key + size) so a restore can be done.',
    inputSchema: obj({ runId: N }, ['runId']),
    run: async ({ runId }) => {
      const b = await prisma.backup.findUnique({ where: { id: runId } });
      if (!b?.objectKey || !b.storageProviderId) throw new Error('Run has no stored objects');
      const d = await destinationFor(b.storageProviderId);
      return await d.list(`${b.objectKey}/`);
    },
  },
};

router.post('/', async (req, res) => {
  if (!hasValidApiKey(req)) return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
  const { id, method, params } = req.body || {};
  const ok = (result: any) => res.json({ jsonrpc: '2.0', id, result });
  const bad = (code: number, message: string) => res.json({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mccloud-backup', version: '1.0.0' } });
    if (method === 'notifications/initialized' || method?.startsWith('notifications/')) return res.status(202).end();
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })) });
    if (method === 'tools/call') {
      const t = tools[params?.name];
      if (!t) return bad(-32602, 'Unknown tool');
      try { return ok({ content: [{ type: 'text', text: JSON.stringify(j(await t.run(params.arguments || {})), null, 2) }] }); }
      catch (e: any) { return ok({ isError: true, content: [{ type: 'text', text: String(e?.message || e) }] }); }
    }
    return bad(-32601, 'Method not found');
  } catch (e: any) { return bad(-32603, e?.message || 'Internal error'); }
});

router.get('/', (_req, res) => res.status(405).set('Allow', 'POST').end());

export default router;
