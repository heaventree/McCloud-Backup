import prisma from '../prisma';
import logger from '../utils/logger';

/** Log always; also POST to ALERT_WEBHOOK_URL (Zulip/Teams/any JSON endpoint) when set. */
export async function alert(text: string) {
  logger.error('[McCloud Backup ALERT] ' + text);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `[Claude] McCloud Backup: ${text}` }) });
  } catch (e: any) { logger.error('Alert delivery failed', { error: e?.message }); }
}

/** Alert on schedules whose site has no completed backup in the last 36h. */
export async function checkFreshness() {
  const cutoff = new Date(Date.now() - 36 * 3600 * 1000);
  const scheds = await prisma.backupSchedule.findMany({ where: { enabled: true } });
  for (const s of scheds) {
    const site = await prisma.site.findUnique({ where: { id: s.siteId } });
    if (!site) continue;
    const ok = await prisma.backup.findFirst({ where: { siteId: s.siteId, status: 'completed', completedAt: { gte: cutoff } } });
    if (!ok) await alert(`${site.name} has no verified backup in 36h`);
  }
}
