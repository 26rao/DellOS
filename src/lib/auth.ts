import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getAppConfig } from './config';

function sha256(val: string): Buffer {
  return crypto.createHash('sha256').update(val).digest();
}

export function safeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

export function isCronAuthorized(req: NextRequest): boolean {
  const secret = getAppConfig().cronSecret;
  if (!secret) return false;
  const auth = req.headers.get('authorization') || '';
  const alt = req.headers.get('x-cron-secret') || '';
  return (
    (auth.startsWith('Bearer ') && safeTokenEqual(auth.slice(7).trim(), secret)) ||
    safeTokenEqual(alt, secret)
  );
}
