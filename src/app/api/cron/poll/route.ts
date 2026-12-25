import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { isCronAuthorized } from '@/lib/auth';
import { getStore } from '@/lib/store';
import { pollTmsOpenNdrs } from '@/lib/orchestrator';

export const dynamic = 'force-dynamic';

async function run(req: NextRequest) {
  const cfg = getAppConfig();
  if (!cfg.cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is required.' }, { status: 503 });
  }
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (cfg.requireSharedRedis && !(cfg.upstashUrl && cfg.upstashToken)) {
    return NextResponse.json({ error: 'Shared storage is unavailable.' }, { status: 503 });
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
    const result = await pollTmsOpenNdrs({ apiKey: cfg.tmsApiKey, maxPages: 3, perPage: 50, scheduled: true });
    return NextResponse.json({ ok: true, skipped_overlap: false, ...result, at: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: 'Could not poll sandbox TMS.', at: new Date().toISOString() },
      { status: 502 },
    );
  } finally {
    await store.releaseLock('cron:poll', locked);
  }
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
