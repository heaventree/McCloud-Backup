# McCloud Backup – handover

Live: https://mccloudbackup.com (Dokploy app `mccloud-backup-t68mfs`, Contabo). Repo: heaventree/mccloud-backup, branch `main`.

## How backups work now (the "engine", `server/engine/`)
- **Agent** produces backup streams. `ssh` agent (default for everything new): runs commands on the site over SSH and streams stdout straight to storage – nothing is written on the client server. `wp-plugin` agent is legacy (needs UpdraftPlus; not used).
- **Destination** receives them. `backblaze`/`s3` = S3 API (`destinations/s3.ts`). `rclone` = OneDrive, Google Drive, FTP/SFTP, Dropbox etc. (`destinations/rclone.ts`, rclone is installed in the image).
- **Runner** (`runner.ts`): per site one run at a time; every file is size-verified after upload; run only becomes `completed` + `verifiedAt` when all files verified. Then retention (`retention.ts`) prunes to N newest (min 3) and failures raise an alert (`alerts.ts`).
- **Scheduler** (`scheduler.ts`): 60s tick over `engine_schedules`. `DISABLE_SCHEDULER=1` turns it off. Freshness check every 6h alerts if no verified backup in 36h.
- Storage layout: `<prefix>/sites/<id>-<slug>/<ISO timestamp>/{database.sql.gz,files.tar.gz}`.
- Site SSH access (host/user/private key/jobs) is stored AES-encrypted in `sites.agent_config` (key = `ENCRYPTION_KEY`).

## Access
- Browser: login → console page (sites, runs, destinations, change password).
- Machines/Claude: `POST /mcp` JSON-RPC (MCP) with `Authorization: Bearer $MCB_API_KEY` (env on the service). Tools: status, list_destinations, add_destination, add_rclone_destination, list_sites, add_site, run_backup, list_runs, restore_info. REST equivalents under `/api/engine/*` also accept the bearer key.
- `add_site` presets (`presets.ts`): `wordpress` (wp-cli db export + tar), `laravel` (mysqldump from .env + tar), `files`.

## Env vars
`DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `MCB_API_KEY` (≥24 chars), optional `ALERT_WEBHOOK_URL` (JSON `{text}` POST), `DISABLE_SCHEDULER`.

## Deploy (manual, host has no GitHub creds)
On the Contabo host in `/etc/dokploy/applications/mccloud-backup-t68mfs/code`: `git fetch origin main && git reset --hard origin/main`, `docker build -t mccloud-backup-t68mfs:latest .`, `docker service update --force --image mccloud-backup-t68mfs:latest mccloud-backup-t68mfs`. Run long builds with nohup.

## DANGER
- **Never run `prisma db push`** – the live DB has tables/columns not in `schema.prisma`; it would drop them. Apply additive SQL by hand.
- `/api/engine` and `/mcp` bypass the HTML input sanitiser on purpose (it corrupts shell commands/keys).

## Known gaps / next
- Old UI pages (sites, storage-providers, backup-history…) still use legacy routes; the new console page replaces the dashboard only.
- OneDrive/GDrive need an OAuth token from `rclone authorize`; none configured yet.
- Backblaze key currently reuses the HT-SERVERS key under prefix `mccloud/` – create a dedicated scoped key.
- SQLite apps (merchantcore.ie) are backed up as raw file copy; use `sqlite3 .backup` job for a guaranteed-consistent copy.
- WordPress plugin zip served at `/api/plugins/wordpress` is stale (old BackupSheep 1.8); plugin source in `wordpress-plugin/` is renamed but not rebuilt.
- Restore is manual: `restore_info` lists objects; download from B2, `gunzip < database.sql.gz | wp db import -`, `tar xzf files.tar.gz`.
