import crypto from 'crypto';
import type { Request } from 'express';

/** Machine access: `Authorization: Bearer <MCB_API_KEY>` (env on the service). Constant-time compare. */
export function hasValidApiKey(req: Request): boolean {
  const want = process.env.MCB_API_KEY;
  const h = req.headers.authorization || '';
  if (!want || want.length < 24 || !h.startsWith('Bearer ')) return false;
  const a = crypto.createHash('sha256').update(h.slice(7)).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}
