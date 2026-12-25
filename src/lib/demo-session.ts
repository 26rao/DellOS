import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from './config';
import { getStore } from './store';

const cookieName = 'dellos_demo_session';

function sessionHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function getDemoSession(req: NextRequest) {
  const token = req.cookies.get(cookieName)?.value;
  return token && /^[a-f0-9]{48}$/.test(token) ? sessionHash(token) : undefined;
}

export function demoSession(req: NextRequest) {
  const existing = getDemoSession(req);
  const token = existing ? undefined : randomBytes(24).toString('hex');
  return {
    id: existing ?? sessionHash(token!),
    respond(body: unknown, status = 200) {
      const res = NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
      if (token) {
        res.cookies.set(cookieName, token, {
          httpOnly: true, sameSite: 'lax', secure: req.nextUrl.protocol === 'https:' || getAppConfig().isVercelProd,
          path: '/', maxAge: 86400,
        });
      }
      return res;
    },
  };
}

export async function ownsDemoCase(req: NextRequest, id: string): Promise<boolean> {
  const session = getDemoSession(req);
  if (!session || !/^conv_[a-f0-9]{12,32}$/.test(id)) return false;
  const c = await getStore().getCase(id, true);
  return c?.demo_session_id === session;
}

export async function limitPublicWrite(req: NextRequest, operation: string, limit: number, globalLimit?: number) {
  const cfg = getAppConfig();
  if (cfg.requireSharedRedis && !(cfg.upstashUrl && cfg.upstashToken)) {
    return NextResponse.json({ error: 'Shared storage is unavailable.' }, { status: 503 });
  }
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Cross-site writes are disabled.' }, { status: 403 });
  }
  // Vercel sets this header at its edge. Local requests share one budget.
  const ip = cfg.isVercelProd ? (req.headers.get('x-vercel-forwarded-for') ?? 'unknown').split(',')[0].trim() : 'local';
  const store = getStore();
  try {
    const allowed = await store.takeRateSlot(`${operation}:${sessionHash(ip)}`, limit, 60);
    if (allowed && (!globalLimit || await store.takeRateSlot(`${operation}:all`, globalLimit, 60))) return null;
  } catch {
    return NextResponse.json({ error: 'Shared storage is unavailable.' }, { status: 503 });
  }
  return NextResponse.json({ error: 'Too many requests. Please try again shortly.' }, {
    status: 429, headers: { 'Retry-After': '60' },
  });
}
