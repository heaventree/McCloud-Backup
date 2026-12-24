/**
 * SSH agent: runs dump/archive commands on the server and streams their output
 * straight to the destination. Nothing is written to the server's disk, and
 * works for WordPress (wp-cli), Laravel, or any app with a shell.
 *
 * Site.agentConfig (encrypted JSON):
 * {
 *   host, port?, user, privateKey,
 *   jobs: [{ name: "db.sql.gz", cmd: "cd /var/www/site && wp db export - | gzip -c" },
 *          { name: "files.tar.gz", cmd: "tar czf - -C /var/www/site --exclude=./wp-content/cache ." }]
 * }
 */
import { Client } from 'ssh2';
import { PassThrough } from 'stream';
import type { Agent, AgentSite, AgentResult } from './types';
import { decrypt } from '../../security/simple-encryption';
import prisma from '../../prisma';

export interface SshJob { name: string; cmd: string }
export interface SshConfig { host: string; port?: number; user: string; privateKey: string; jobs: SshJob[] }

function connect(cfg: SshConfig): Promise<Client> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    c.on('ready', () => resolve(c)).on('error', reject).connect({
      host: cfg.host, port: cfg.port || 22, username: cfg.user, privateKey: cfg.privateKey,
      readyTimeout: 20_000, keepaliveInterval: 15_000,
    });
  });
}

export const sshAgent: Agent = {
  async produce(site: AgentSite): Promise<AgentResult> {
    const row = await prisma.site.findUnique({ where: { id: site.id } });
    if (!row?.agentConfig) throw new Error('Site has no agent config');
    const cfg: SshConfig = JSON.parse(decrypt(row.agentConfig));
    if (!cfg.jobs?.length) throw new Error('No jobs configured');

    return {
      files: cfg.jobs.map((job) => ({
        name: job.name,
        open: async () => {
          const conn = await connect(cfg);
          const out = new PassThrough();
          let stderr = '';
          conn.exec(job.cmd, (err, ch) => {
            if (err) { out.destroy(err); conn.end(); return; }
            ch.stderr.on('data', (d: Buffer) => { stderr += d.toString().slice(0, 2000); });
            ch.pipe(out);
            out.on('close', () => { ch.close(); conn.end(); });
            ch.on('close', (code: number) => {
              conn.end();
              if (code !== 0) out.destroy(new Error(`Job "${job.name}" exited ${code}: ${stderr.trim()}`));
            });
          });
          return { stream: out };
        },
      })),
    };
  },
};
