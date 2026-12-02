/**
 * WordPress via the McCloud Backup plugin: asks the site to build a backup,
 * then pulls the files. No destination keys ever reach the site.
 */
import axios from 'axios';
import type { Agent, AgentSite, AgentResult } from './types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DONE = new Set(['completed', 'complete', 'success', 'finished']);
const FAILED = new Set(['failed', 'error']);

export const wpPluginAgent: Agent = {
  async produce(site: AgentSite, runId: string): Promise<AgentResult> {
    const base = `${site.url.replace(/\/+$/, '')}/wp-json/mccloud-backup/v2`;
    const params = { api_key: site.apiKey };
    const http = axios.create({ timeout: 60_000 });

    const v = await http.get(`${base}/validate`, { params });
    if (v.data?.status !== 'success') throw new Error('Plugin validate failed');

    const start = await http.get(`${base}/backup`, { params: { ...params, backup_id: runId, type: 'full' } });
    if (start.data?.status !== 'success') throw new Error(`Start failed: ${start.data?.message || 'unknown'}`);
    const backupId: string = start.data.backup_id || runId;

    // Poll up to 2h
    const deadline = Date.now() + 2 * 60 * 60 * 1000;
    for (;;) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for backup to finish');
      await sleep(15_000);
      const st = await http.get(`${base}/backup/status`, { params: { ...params, backup_id: backupId } });
      const s = String(st.data?.backup_status?.status || '').toLowerCase();
      if (DONE.has(s)) break;
      if (FAILED.has(s)) throw new Error(`Site reported failure: ${st.data?.backup_status?.error_message || s}`);
    }

    const list = await http.get(`${base}/backup/files`, { params: { ...params, backup_id: backupId } });
    const names: string[] = list.data?.files || [];
    if (!names.length) throw new Error('Site produced no files');

    return {
      files: names.map((name) => ({
        name,
        open: async () => {
          const r = await axios.get(`${base}/backup/download`, {
            params: { ...params, file: name }, responseType: 'stream', timeout: 0,
          });
          const len = Number(r.headers['content-length']);
          return { stream: r.data, size: Number.isFinite(len) ? len : undefined };
        },
      })),
      cleanup: async () => {
        for (const name of names) {
          await http.get(`${base}/backup/delete`, { params: { ...params, file: name, backup_id: backupId } }).catch(() => {});
        }
      },
    };
  },
};
