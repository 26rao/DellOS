import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { getStore } from '@/lib/store';
import { processAllDueReminders } from '@/lib/orchestrator';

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

  const store = getStore();
  const locked = await store.acquireLock('cron:reminders', 240);
  if (!locked) {
    return NextResponse.json({ ok: true, skipped_overlap: true, at: new Date().toISOString() });
  }
  try {
    const summary = await processAllDueReminders(new Date());
    return NextResponse.json({ ok: true, skipped_overlap: false, ...summary, at: new Date().toISOString() });
  } finally {
    await store.releaseLock('cron:reminders');
  }
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
