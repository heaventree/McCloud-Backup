/**
 * Fires stored schedules. Ticks every minute; a schedule runs when nextRun <= now.
 * Missed runs (app was down) run once on the next tick, they are not replayed.
 */
import prisma from '../prisma';
import logger from '../utils/logger';
import { runBackup } from './runner';

export function computeNextRun(s: {
  frequency: string; dayOfWeek: number | null; hourOfDay: number; minuteOfHour: number;
}, from = new Date()): Date {
  const d = new Date(from);
  d.setUTCSeconds(0, 0);
  d.setUTCHours(s.hourOfDay, s.minuteOfHour);
  const step = () => {
    if (s.frequency === 'hourly') { d.setTime(from.getTime() + 3600_000); d.setUTCMinutes(s.minuteOfHour, 0, 0); return; }
    if (s.frequency === 'weekly') { d.setUTCDate(d.getUTCDate() + 7); return; }
    if (s.frequency === 'monthly') { d.setUTCMonth(d.getUTCMonth() + 1); return; }
    d.setUTCDate(d.getUTCDate() + 1);
  };
  if (s.frequency === 'hourly') { step(); return d; }
  if (s.frequency === 'weekly' && s.dayOfWeek !== null) {
    while (d.getUTCDay() !== s.dayOfWeek || d <= from) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }
  while (d <= from) step();
  return d;
}

async function tick() {
  const now = new Date();
  const due = await prisma.backupSchedule.findMany({
    where: { enabled: true, OR: [{ nextRun: null }, { nextRun: { lte: now } }] },
  });
  for (const s of due) {
    const next = computeNextRun(s, now);
    // first sight of a schedule (nextRun null): just set the clock, don't fire immediately
    if (s.nextRun === null) {
      await prisma.backupSchedule.update({ where: { id: s.id }, data: { nextRun: next } });
      continue;
    }
    await prisma.backupSchedule.update({ where: { id: s.id }, data: { lastRun: now, nextRun: next } });
    try {
      const runId = await runBackup(s.siteId, s.storageProviderId, s.backupType);
      logger.info('Scheduled backup started', { scheduleId: s.id, runId });
    } catch (e: any) {
      logger.error('Scheduled backup could not start', { scheduleId: s.id, error: e?.message });
    }
  }
}

import { checkFreshness } from './alerts';

export function startScheduler() {
  if (process.env.DISABLE_SCHEDULER === '1') { logger.warn('Scheduler disabled by env'); return; }
  logger.info('Backup scheduler started (60s tick)');
  setInterval(() => { checkFreshness().catch(() => {}); }, 6 * 3600_000);
  setInterval(() => { tick().catch((e) => logger.error('Scheduler tick failed', { error: e?.message })); }, 60_000);
}
