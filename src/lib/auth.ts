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

// ponytail: lightweight per-instance rate limit for public sandbox NDR creation (10/min/IP).
// Upgrade to Upstash Redis key if abuse occurs across multiple serverless isolates.
const SANDBOX_RL_KEY = '__dellos_sandbox_ip_rl_v1__';
export function allowSandboxCreate(ip: string, limitPerMin = 10): boolean {
  const g = globalThis as Record<string, unknown>;
  if (!g[SANDBOX_RL_KEY]) g[SANDBOX_RL_KEY] = new Map<string, number[]>();
  const map = g[SANDBOX_RL_KEY] as Map<string, number[]>;
  const now = Date.now();
  const cutoff = now - 60_000;
  const hits = (map.get(ip) || []).filter((t) => t > cutoff);
  if (hits.length >= limitPerMin) {
    map.set(ip, hits);
    return false;
  }
  hits.push(now);
  map.set(ip, hits);
  return true;
}
