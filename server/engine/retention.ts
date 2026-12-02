import prisma from '../prisma';
import logger from '../utils/logger';
import { destinationFor } from './runner';

/** Keep the newest `keep` completed backups per site+destination; delete the rest from storage. */
export async function enforceRetention(siteId: number, providerId: number): Promise<number> {
  const sched = await prisma.backupSchedule.findFirst({ where: { siteId, storageProviderId: providerId } });
  const keep = Math.max(sched?.retentionCount ?? 14, 3); // never fewer than 3
  const done = await prisma.backup.findMany({
    where: { siteId, storageProviderId: providerId, status: 'completed', objectKey: { not: null } },
    orderBy: { id: 'desc' },
  });
  const old = done.slice(keep);
  if (!old.length) return 0;
  const dest = await destinationFor(providerId);
  let removed = 0;
  for (const b of old) {
    try {
      const items = await dest.list(`${b.objectKey}/`);
      for (const it of items) await dest.remove(it.key);
      await prisma.backup.update({ where: { id: b.id }, data: { status: 'expired' } });
      removed++;
    } catch (e: any) {
      logger.error('Retention delete failed', { backupId: b.id, error: e?.message });
    }
  }
  return removed;
}
