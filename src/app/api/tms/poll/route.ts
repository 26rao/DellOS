import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { isCronAuthorized } from '@/lib/auth';
import { pollTmsOpenNdrs } from '@/lib/orchestrator';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const cfg = getAppConfig();
  let body: { api_key?: string; max_pages?: number; per_page?: number } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // allow empty body to use env TMS_API_KEY (protected by CRON_SECRET in prod)
  }

  const userSuppliedKey = body.api_key?.trim() || '';
  // Never let public demo callers spend quota on the server's configured TMS_API_KEY.
  if (!userSuppliedKey && cfg.isVercelProd) {
    if (!cfg.cronSecret) {
      return NextResponse.json(
        { error: 'CRON_SECRET is required for server-key polling in production. Provide your own sandbox key to poll manually.' },
        { status: 503 },
      );
    }
    if (!isCronAuthorized(req)) {
      return NextResponse.json({ error: 'Unauthorized for server-key polling. Provide a sandbox key or CRON_SECRET.' }, { status: 401 });
    }
  }

  try {
    const result = await pollTmsOpenNdrs({
      apiKey: userSuppliedKey || undefined,
      maxPages: Math.min(5, Math.max(1, body.max_pages ?? 1)),
      perPage: Math.min(50, Math.max(1, body.per_page ?? 20)),
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
