import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { getStore } from '@/lib/store';
import { pollTmsOpenNdrs } from '@/lib/orchestrator';

export const dynamic = 'force-dynamic';

async function run(req: NextRequest) {
  const cfg = getAppConfig();
  if (cfg.isVercelProd && !cfg.cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is required in production.' }, { status: 503 });
  }
  if (cfg.cronSecret) {
    const auth = req.headers.get('authorization') || '';
    const alt = req.headers.get('x-cron-secret') || '';
    if (auth !== `Bearer ${cfg.cronSecret}` && alt !== cfg.cronSecret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  if (!cfg.tmsApiKey) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: 'TMS_API_KEY not configured on server; nothing to poll.',
      at: new Date().toISOString(),
    });
  }

  const store = getStore();
  const locked = await store.acquireLock('cron:poll', 240);
  if (!locked) {
    return NextResponse.json({ ok: true, skipped_overlap: true, at: new Date().toISOString() });
  }
  try {
    const result = await pollTmsOpenNdrs({ apiKey: cfg.tmsApiKey, maxPages: 3, perPage: 50 });
    return NextResponse.json({ ok: true, skipped_overlap: false, ...result, at: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err), at: new Date().toISOString() },
      { status: 502 },
    );
  } finally {
    await store.releaseLock('cron:poll');
  }
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
