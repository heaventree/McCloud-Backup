/**
 * S3-compatible destination (Backblaze B2, AWS S3, MinIO, ...).
 * Credentials live only in the app, encrypted at rest in storage_providers.config.
 */
import {
  S3Client, HeadObjectCommand, DeleteObjectCommand, ListObjectsV2Command, PutObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type { Readable } from 'stream';
import { encrypt, decrypt } from '../../security/simple-encryption';

import type { Destination } from './types';
export interface S3Config {
  endpoint?: string;   // e.g. https://s3.eu-central-003.backblazeb2.com (omit for AWS)
  region: string;
  bucket: string;
  keyId: string;
  appKey: string;      // plaintext in memory, encrypted when stored
  prefix?: string;     // folder inside the bucket
}

export function sealConfig(cfg: S3Config): string {
  return encrypt(JSON.stringify(cfg));
}
export function openConfig(stored: string): S3Config {
  return JSON.parse(decrypt(stored)) as S3Config;
}

export class S3Destination implements Destination {
  private client: S3Client;
  constructor(private cfg: S3Config) {
    this.client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: !!cfg.endpoint,
      // S3-compatible stores (Backblaze etc.) reject the SDK's default streaming checksums
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: cfg.keyId, secretAccessKey: cfg.appKey },
    });
  }

  key(rel: string): string {
    const p = (this.cfg.prefix || '').replace(/^\/+|\/+$/g, '');
    return p ? `${p}/${rel}` : rel;
  }

  /** Round-trip test: write, read back size, delete. Proves the key can write. */
  async test(): Promise<{ ok: boolean; message: string }> {
    const k = this.key(`.mccloud-test-${Date.now()}`);
    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.cfg.bucket, Key: k, Body: 'ok' }));
      const h = await this.client.send(new HeadObjectCommand({ Bucket: this.cfg.bucket, Key: k }));
      await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: k }));
      return { ok: h.ContentLength === 2, message: 'write/read/delete OK' };
    } catch (e: any) {
      return { ok: false, message: e?.message || String(e) };
    }
  }

  /** Streaming multipart upload; returns bytes written. */
  async upload(rel: string, body: Readable): Promise<number> {
    const up = new Upload({
      client: this.client,
      params: { Bucket: this.cfg.bucket, Key: this.key(rel), Body: body },
      queueSize: 3,
      partSize: 16 * 1024 * 1024,
    });
    await up.done();
    return (await this.head(rel)).size;
  }

  async head(rel: string): Promise<{ size: number }> {
    const h = await this.client.send(new HeadObjectCommand({ Bucket: this.cfg.bucket, Key: this.key(rel) }));
    return { size: Number(h.ContentLength ?? 0) };
  }

  async list(relPrefix: string): Promise<{ key: string; size: number; modified?: Date }[]> {
    const out: { key: string; size: number; modified?: Date }[] = [];
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({
        Bucket: this.cfg.bucket, Prefix: this.key(relPrefix), ContinuationToken: token,
      }));
      const strip = (k: string) => { const pre = this.key(''); return pre && k.startsWith(pre) ? k.slice(pre.length) : k; };
      for (const o of r.Contents || []) out.push({ key: strip(o.Key!), size: Number(o.Size ?? 0), modified: o.LastModified });
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }

  async remove(rel: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: this.key(rel) }));
  }
}
