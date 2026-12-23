import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import {
  clearOpsSessionCookie,
  getOpsAuthStatus,
  safeTokenEqual,
  setOpsSessionCookie,
} from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const status = getOpsAuthStatus(req);
  return NextResponse.json(status);
}

export async function POST(req: NextRequest) {
  const cfg = getAppConfig();
  if (!cfg.opsAccessToken) {
    if (cfg.isVercelProd) {
      return NextResponse.json(
        { error: 'OPS_ACCESS_TOKEN is not configured on this deployment.' },
        { status: 503 },
      );
    }
    return NextResponse.json({ ok: true, mode: 'unconfigured-local' });
  }

  let body: { password?: unknown };
  try {
    body = (await req.json()) as { password?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const supplied = typeof body.password === 'string' ? body.password : '';
  if (!safeTokenEqual(supplied, cfg.opsAccessToken)) {
    return NextResponse.json({ error: 'Invalid access password.' }, { status: 401 });
  }

  const res = NextResponse.json({ ok: true });
  setOpsSessionCookie(res);
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  clearOpsSessionCookie(res);
  return res;
}
