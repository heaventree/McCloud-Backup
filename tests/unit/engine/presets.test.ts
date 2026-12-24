import { execSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { jobsFor } from '../../../server/engine/presets';

/** Build a fake WordPress folder, run the real files job, and list what ends up in the archive. */
function archived(files: string[]): string[] {
  const root = mkdtempSync(join(tmpdir(), 'wp-'));
  for (const f of files) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), 'x');
  }
  const job = jobsFor('wordpress', root).find((j) => j.name === 'files.tar.gz')!;
  const out = execSync(`set -o pipefail; ${job.cmd} | tar tzf -`, { encoding: 'utf8', shell: '/bin/bash' });
  return out.split('\n').filter((l) => l && !l.endsWith('/')).map((l) => l.replace(/^\.\//, '')).sort();
}

describe('wordpress files job', () => {
  it('keeps the site and drops junk', () => {
    const kept = [
      'index.php',
      'wp-config.php',
      'wp-content/themes/t/style.css',
      'wp-content/plugins/p/p.php',
      'wp-content/uploads/2026/12/photo.jpg',
      'wp-content/uploads/2026/12/brochure.zip', // a real download: keep
      'wp-content/uploads/2026/12/plans.tar', // uploads keep .tar/.tgz
      'wp-content/uploads/2026/12/plans.tgz',
    ];
    const junk = [
      'error_log',
      'wp-admin/error_log',
      'wp-content/debug.log',
      'wp-content/cache/page.html',
      'wp-content/litespeed/css/a.css',
      'wp-content/ai1wm-backups/site.wpress',
      'wp-content/updraft/backup.zip',
      'wp-content/wpvividbackups/a.zip',
      'wp-content/backups-dup-lite/a.zip',
      'wp-content/uploads/backwpup-abc-backups/a.zip',
      'wp-content/upgrade/tmp.zip',
      'site-old.zip',
      'db-dump.sql.gz',
      'wp-content/old-plugin.zip',
      'wp-content/full-backup.tar',
      'wp-content/full-backup.tgz',
      'old.wpress',
      '.git/HEAD',
    ];
    expect(archived([...kept, ...junk])).toEqual([...kept].sort());
  });

  it('still exports the database', () => {
    const names = jobsFor('wordpress', '/var/www/site').map((j) => j.name);
    expect(names).toEqual(['database.sql.gz', 'files.tar.gz']);
  });
});
