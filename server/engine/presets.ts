/** Ready-made backup jobs so enrolling a site is one call. All stream to stdout; nothing is written on the server. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const EXC = (xs: string[]) => xs.map((x) => `--exclude=${x}`).join(' ');
// `rootOnly` patterns go after --no-wildcards-match-slash, so `./*.zip` matches only the top folder.
const TAR = (path: string, ex: string[], rootOnly: string[] = []) => {
  const root = rootOnly.length ? ` --no-wildcards-match-slash ${EXC(rootOnly)}` : '';
  return `bash -c ${q(`tar czf - --warning=no-file-changed -C ${path} ${EXC(ex)}${root} . ; rc=$?; [ $rc -le 1 ] && exit 0 || exit $rc`)}`;
};

/** Junk that only wastes backup space: logs, caches, other plugins' backup copies, update leftovers. */
export const WP_JUNK = [
  './wp-content/cache', './wp-content/uploads/cache', './wp-content/litespeed', './wp-content/et-cache',
  './wp-content/ai1wm-backups', './wp-content/updraft', './wp-content/backups-dup-lite', './wp-content/backups-dup-pro',
  './wp-content/wpvividbackups', './wp-content/backup-db', './wp-content/backupwordpress-*', './wp-content/aiowps_backups',
  './wp-content/uploads/backwpup*', './wp-content/uploads/backupbuddy_backups', './wp-content/uploads/wp-staging/backups',
  './wp-content/upgrade', './wp-content/upgrade-temp-backup',
  '*.log', 'error_log', '*.wpress', '.git', 'node_modules',
];

/** Archives and dumps left in the site root or wp-content root (the database is backed up separately).
 *  Zips inside uploads are kept: those can be real downloads. */
export const WP_ROOT_JUNK = [
  './*.zip', './*.tar', './*.tar.gz', './*.tgz', './*.sql', './*.sql.gz',
  './wp-content/*.zip', './wp-content/*.tar', './wp-content/*.tar.gz', './wp-content/*.tgz', './wp-content/*.sql', './wp-content/*.sql.gz',
];

export type Kind = 'wordpress' | 'laravel' | 'mysql-app' | 'files';

export function jobsFor(kind: Kind, path: string, extra: string[] = []) {
  const files = (ex: string[], rootOnly: string[] = []) => ({ name: 'files.tar.gz', cmd: TAR(path, [...ex, ...extra], rootOnly) });
  if (kind === 'wordpress') return [
    { name: 'database.sql.gz', cmd: `bash -o pipefail -c ${q(`cd ${path} && wp db export - --skip-plugins --skip-themes 2>/dev/null | gzip -c`)}` },
    files(WP_JUNK, WP_ROOT_JUNK),
  ];
  if (kind === 'laravel') return [
    { name: 'database.sql.gz', cmd: `bash -o pipefail -c ${q(`cd ${path} && g(){ grep -m1 "^$1=" .env | cut -d= -f2- | tr -d '"'"'"'\\r'; }; MYSQL_PWD="$(g DB_PASSWORD)" mysqldump --single-transaction --no-tablespaces -h "$(g DB_HOST)" -P "$(g DB_PORT)" -u "$(g DB_USERNAME)" "$(g DB_DATABASE)" | gzip -c`)}` },
    files(['./vendor', './node_modules', './storage/logs', './storage/framework/cache', './.git']),
  ];
  if (kind === 'mysql-app') return [files(['./node_modules', './.git'])];
  return [files(['./node_modules', './.git'])];
}
