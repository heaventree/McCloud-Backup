import type { Readable } from 'stream';
export interface Destination {
  test(): Promise<{ ok: boolean; message: string }>;
  upload(rel: string, body: Readable): Promise<number>;
  head(rel: string): Promise<{ size: number }>;
  list(relPrefix: string): Promise<{ key: string; size: number; modified?: Date }[]>;
  remove(rel: string): Promise<void>;
}
