/**
 * Destination via the rclone binary — covers OneDrive, Google Drive, FTP/SFTP, Dropbox and 40+ more
 * with one code path. Config is passed through RCLONE_CONFIG_* env vars (never written to disk).
 * cfg: { remoteType: 'onedrive'|'drive'|'ftp'|'sftp'|..., options: {token:'{...}', host:'..', user:'..', pass:'..'}, root: 'McCloudBackup' }
 */
import { spawn, execFile } from 'child_process';
import { Readable } from 'stream';
import { promisify } from 'util';
import { encrypt, decrypt } from '../../security/simple-encryption';
import type { Destination } from './types';

const exec = promisify(execFile);

export interface RcloneConfig { remoteType: string; options: Record<string, string>; root?: string }
export const sealRclone = (c: RcloneConfig) => encrypt(JSON.stringify(c));
export const openRclone = (s: string): RcloneConfig => JSON.parse(decrypt(s));

export class RcloneDestination implements Destination {
  constructor(private cfg: RcloneConfig) {}
  private env() {
    const e: Record<string, string> = { ...process.env as any, RCLONE_CONFIG_DEST_TYPE: this.cfg.remoteType };
    for (const [k, v] of Object.entries(this.cfg.options)) e[`RCLONE_CONFIG_DEST_${k.toUpperCase()}`] = v;
    return e;
  }
  private path(rel: string) { return `dest:${[this.cfg.root || 'McCloudBackup', rel].filter(Boolean).join('/')}`; }

  async test() {
    try {
      const rel = `_test/${Date.now()}.txt`;
      const up = await this.upload(rel, Readable.from([Buffer.from('mccloud-backup test')]));
      if (up !== 19) return { ok: false, message: `size mismatch ${up}` };
      await this.remove(rel);
      return { ok: true, message: 'write/read/delete ok' };
    } catch (e: any) { return { ok: false, message: String(e?.message || e).slice(0, 300) }; }
  }

  upload(rel: string, body: Readable): Promise<number> {
    return new Promise((resolve, reject) => {
      const p = spawn('rclone', ['rcat', this.path(rel)], { env: this.env() });
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      body.on('error', (e) => { p.kill(); reject(e); });
      p.on('error', reject);
      p.on('close', async (code) => {
        if (code !== 0) return reject(new Error(`rclone rcat failed: ${err.slice(-300)}`));
        try { resolve((await this.head(rel)).size); } catch (e) { reject(e); }
      });
      body.pipe(p.stdin);
    });
  }

  async head(rel: string) {
    const { stdout } = await exec('rclone', ['lsjson', '--files-only', this.path(rel)], { env: this.env() });
    const a = JSON.parse(stdout);
    if (!a.length) throw new Error('not found');
    return { size: Number(a[0].Size) };
  }

  async list(relPrefix: string) {
    const dir = relPrefix.replace(/\/+$/, '');
    const { stdout } = await exec('rclone', ['lsjson', '-R', '--files-only', this.path(dir)], { env: this.env(), maxBuffer: 64 * 1024 * 1024 }).catch(() => ({ stdout: '[]' }));
    return JSON.parse(stdout).map((o: any) => ({ key: `${dir}/${o.Path}`, size: Number(o.Size), modified: new Date(o.ModTime) }));
  }

  async remove(rel: string) { await exec('rclone', ['deletefile', this.path(rel)], { env: this.env() }); }
}
