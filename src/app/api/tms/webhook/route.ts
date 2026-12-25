import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { safeTokenEqual } from '@/lib/auth';
import { getStore } from '@/lib/store';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { safeLog } from '@/lib/safety';
import type { TmsNdrEvent } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const cfg = getAppConfig();
  if (!cfg.webhookSecret) {
    return NextResponse.json({ error: 'WEBHOOK_SECRET is required.' }, { status: 503 });
  }
  const provided = req.headers.get('x-webhook-secret') || '';
  if (!safeTokenEqual(provided, cfg.webhookSecret)) {
    return NextResponse.json({ error: 'Invalid webhook secret.' }, { status: 401 });
  }
  if (cfg.requireSharedRedis && !(cfg.upstashUrl && cfg.upstashToken)) {
    return NextResponse.json({ error: 'Shared storage is unavailable.' }, { status: 503 });
  }

  let body: { event?: string; data?: TmsNdrEvent; ndr?: TmsNdrEvent } & Partial<TmsNdrEvent>;
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const ndr = (body?.data || body?.ndr || body) as TmsNdrEvent;
  if (!ndr?.ndr_id || !ndr?.awb) {
    return NextResponse.json({ error: 'Webhook payload missing ndr_id or awb.' }, { status: 400 });
  }

  const store = getStore();
  const eventKey = `webhook:ndr:${ndr.ndr_id}`;
  if (await store.isEventProcessed(eventKey)) {
    return NextResponse.json({ ok: true, deduplicated: true, ndr_id: ndr.ndr_id });
  }

  const res = await startConversationFromNdr(ndr, {
    source: 'webhook',
    tmsApiKey: cfg.tmsApiKey || undefined,
    skipIfExists: true,
  });
  await store.markEventProcessed(eventKey);
  safeLog('info', 'tms.webhook_ingested', { ndr_id: ndr.ndr_id, awb: ndr.awb, deduplicated: res.deduplicated });

  return NextResponse.json({
    ok: true,
    deduplicated: res.deduplicated,
    conversation_id: res.caseRecord.conversation_id,
    awb: ndr.awb,
  });
}
