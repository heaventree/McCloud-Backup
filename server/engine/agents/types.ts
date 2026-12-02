import type { Readable } from 'stream';

export interface AgentSite { id: number; name: string; url: string; apiKey: string; agent: string }

export interface AgentFile {
  name: string;
  open(): Promise<{ stream: Readable; size?: number }>;
}

export interface AgentResult {
  files: AgentFile[];
  /** Called after upload + verify succeeds (e.g. delete the temp archive on the site). */
  cleanup?: () => Promise<void>;
}

/** An agent knows how to produce backup files for one kind of site. */
export interface Agent {
  produce(site: AgentSite, runId: string): Promise<AgentResult>;
}
