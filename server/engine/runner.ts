/**
 * Runs one backup: agent produces files -> stream to destination -> verify size
 * -> record result. A run only counts as "completed" if every file verified.
 */
import prisma from '../prisma';
import logger from '../utils/logger';
import { enforceRetention } from './retention';
import { alert } from './alerts';
import { S3Destination, openConfig } from './destinations/s3';
import { RcloneDestination, openRclone } from './destinations/rclone';
import type { Destination } from './destinations/types';
import { getAgent } from './agents';
import { Transform } from 'stream';

const running = new Set<number>(); // siteIds in flight (one run per site at a time)

export async function destinationFor(providerId: number): Promise<Destination> {
  const p = await prisma.storageProvider.findUnique({ where: { id: providerId } });
  if (!p || !p.enabled) throw new Error(`Destination ${providerId} not found or disabled`);
  if (p.type === 'rclone') return new RcloneDestination(openRclone(p.config));
  if (!['backblaze', 's3'].includes(p.type)) throw new Error(`Destination type "${p.type}" not supported by engine yet`);
  return new S3Destination(openConfig(p.config));
}

/**
 * The host dropped the connection mid-file (e.g. 20i ends long SSH sessions: the job then
 * "exited null", with no exit code). Retrying just that file usually works; each try opens a new
 * connection and re-uploads the same object key, so a partial copy is overwritten.
 */
const TRANSIENT = /closed by remote host|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|Timed out while waiting for handshake/i;

export function transientReason(msg: string): string | null {
  // A real exit code or a size mismatch is a real failure, whatever its stderr or file name says.
  if (/^Verify failed/.test(msg)) return null;
  const job = /^Job ".*?" exited (\S+?):/.exec(msg);
  if (job) return job[1] === 'null' || job[1] === 'undefined' ? 'exited without status' : null;
  return TRANSIENT.exec(msg)?.[0] ?? null;
}

export const isTransient = (msg: string) => transientReason(msg) !== null;

export const RETRY_DELAYS_MS = [30_000, 120_000];

export async function withRetry<T>(
  name: string,
  fn: () => Promise<T>,
  ctx: Record<string, unknown> = {},
  delays: number[] = RETRY_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      const msg = String(e?.message || e);
      const reason = transientReason(msg);
      if (attempt >= delays.length || !reason) throw e;
      logger.warn('Backup file failed, retrying', { ...ctx, file: name, attempt: attempt + 1, reason });
      await sleep(delays[attempt]);
    }
  }
}

export async function runBackup(siteId: number, providerId: number, type = 'full'): Promise<number> {
  if (running.has(siteId)) throw new Error(`Backup already running for site ${siteId}`);
  running.add(siteId);

  const site = await prisma.site.findUnique({ where: { id: siteId } });
  if (!site) { running.delete(siteId); throw new Error(`Site ${siteId} not found`); }

  const run = await prisma.backup.create({
    data: { siteId, storageProviderId: providerId, backupType: type, status: 'in_progress', startedAt: new Date() },
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const folder = `sites/${site.id}-${site.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}/${stamp}`;

  // fire-and-forget; caller gets the run id immediately
  (async () => {
    try {
      const dest = await destinationFor(providerId);
      const result = await getAgent(site.agent).produce(
        { id: site.id, name: site.name, url: site.url, apiKey: site.apiKey, agent: site.agent },
        String(run.id),
      );

      let total = 0;
      for (const f of result.files) {
        const rel = `${folder}/${f.name}`;
        const once = async () => {
          const { stream, size } = await f.open();
          // count bytes as they pass so unknown-length streams can still be verified
          let sent = 0;
          const counter = new Transform({ transform(chunk, _e, cb) { sent += chunk.length; cb(null, chunk); } });
          stream.on('error', (err) => counter.destroy(err));
          let written: number;
          try {
            written = await dest.upload(rel, stream.pipe(counter));
          } catch (err) {
            stream.destroy(); // closes the source (and its SSH session) before a retry opens a new one
            throw err;
          }
          const expected = size ?? sent;
          if (written !== expected) {
            throw new Error(`Verify failed for ${f.name}: sent ${expected} bytes, stored ${written}`);
          }
          if (written === 0) throw new Error(`Verify failed for ${f.name}: empty object`);
          return written;
        };
        total += await withRetry(f.name, once, { runId: run.id, siteId });
      }

      await prisma.backup.update({
        where: { id: run.id },
        data: {
          status: 'completed', completedAt: new Date(), verifiedAt: new Date(),
          sizeBytes: BigInt(total), objectKey: folder, storagePath: folder,
          filename: result.files.map((x) => x.name).join(', ').slice(0, 500),
        },
      });
      await prisma.site.update({ where: { id: site.id }, data: { lastBackup: new Date() } });
      await result.cleanup?.();
      await enforceRetention(siteId, providerId).catch((e: any) => logger.error('Retention failed', { error: e?.message }));
      logger.info('Backup completed', { runId: run.id, siteId, bytes: total });
    } catch (e: any) {
      void alert(`Backup failed for ${site.name}: ${String(e?.message || e).slice(0, 300)}`);
      logger.error('Backup failed', { runId: run.id, siteId, error: e?.message });
      await prisma.backup.update({
        where: { id: run.id },
        data: { status: 'failed', completedAt: new Date(), error: String(e?.message || e).slice(0, 2000) },
      }).catch(() => {});
    } finally {
      running.delete(siteId);
    }
  })();

  return run.id;
}
