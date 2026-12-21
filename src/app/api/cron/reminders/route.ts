import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { processAllDueReminders } from '@/lib/orchestrator';

export const dynamic = 'force-dynamic';

async function run(req: NextRequest) {
  const cfg = getAppConfig();
  if (cfg.cronSecret) {
    const auth = req.headers.get('authorization') || '';
    if (auth !== `Bearer ${cfg.cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }
  const summary = await processAllDueReminders(new Date());
  return NextResponse.json({ ok: true, ...summary, at: new Date().toISOString() });
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
