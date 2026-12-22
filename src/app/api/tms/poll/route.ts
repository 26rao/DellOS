import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { pollTmsOpenNdrs } from '@/lib/orchestrator';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const cfg = getAppConfig();
  let body: { api_key?: string; max_pages?: number; per_page?: number } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // allow empty body to use env TMS_API_KEY (protected below)
  }

  // Using the server's configured TMS_API_KEY is a privileged operation; require CRON_SECRET in production.
  const usingServerKey = !body.api_key?.trim();
  if (usingServerKey && cfg.isVercelProd) {
    if (!cfg.cronSecret) {
      return NextResponse.json({ error: 'CRON_SECRET required for server-key polling in production.' }, { status: 503 });
    }
    const auth = req.headers.get('authorization') || '';
    const alt = req.headers.get('x-cron-secret') || '';
    if (auth !== `Bearer ${cfg.cronSecret}` && alt !== cfg.cronSecret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  try {
    const result = await pollTmsOpenNdrs({
      apiKey: body.api_key?.trim() || undefined,
      maxPages: Math.min(5, Math.max(1, body.max_pages ?? 1)),
      perPage: Math.min(50, Math.max(1, body.per_page ?? 15)),
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
