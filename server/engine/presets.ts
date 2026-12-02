/** Ready-made backup jobs so enrolling a site is one call. All stream to stdout; nothing is written on the server. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const EXC = (xs: string[]) => xs.map((x) => `--exclude=${x}`).join(' ');
const TAR = (path: string, ex: string[]) =>
  `bash -c ${q(`tar czf - --warning=no-file-changed -C ${path} ${EXC(ex)} . ; rc=$?; [ $rc -le 1 ] && exit 0 || exit $rc`)}`;

export type Kind = 'wordpress' | 'laravel' | 'mysql-app' | 'files';

export function jobsFor(kind: Kind, path: string, extra: string[] = []) {
  const files = (ex: string[]) => ({ name: 'files.tar.gz', cmd: TAR(path, [...ex, ...extra]) });
  if (kind === 'wordpress') return [
    { name: 'database.sql.gz', cmd: `bash -o pipefail -c ${q(`cd ${path} && wp db export - --skip-plugins --skip-themes 2>/dev/null | gzip -c`)}` },
    files(['./wp-content/cache', './wp-content/uploads/cache', './wp-content/ai1wm-backups', './wp-content/updraft']),
  ];
  if (kind === 'laravel') return [
    { name: 'database.sql.gz', cmd: `bash -o pipefail -c ${q(`cd ${path} && g(){ grep -m1 "^$1=" .env | cut -d= -f2- | tr -d '"'"'"'\\r'; }; MYSQL_PWD="$(g DB_PASSWORD)" mysqldump --single-transaction --no-tablespaces -h "$(g DB_HOST)" -P "$(g DB_PORT)" -u "$(g DB_USERNAME)" "$(g DB_DATABASE)" | gzip -c`)}` },
    files(['./vendor', './node_modules', './storage/logs', './storage/framework/cache', './.git']),
  ];
  if (kind === 'mysql-app') return [files(['./node_modules', './.git'])];
  return [files(['./node_modules', './.git'])];
}
