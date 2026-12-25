import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { startEvalConversation } from '@/lib/orchestrator';
import { safeLog } from '@/lib/safety';
import { TmsApiError } from '@/lib/tms-client';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const cfg = getAppConfig();
  if (!cfg.enableEvalHooks) {
    return NextResponse.json({ error: 'Evaluator hooks disabled (set ENABLE_EVAL_HOOKS=true).' }, { status: 403 });
  }

  let body: { awb?: unknown; tms_api_key?: unknown };
  try {
    body = (await req.json()) as { awb?: unknown; tms_api_key?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const awb = typeof body?.awb === 'string' ? body.awb.trim() : '';
  const tmsApiKey = typeof body?.tms_api_key === 'string' ? body.tms_api_key.trim() : '';
  if (!awb || !tmsApiKey) {
    return NextResponse.json({ error: 'Both "awb" and "tms_api_key" are required.' }, { status: 400 });
  }

  try {
    const res = await startEvalConversation(awb, tmsApiKey);
    return NextResponse.json({
      conversation_id: res.conversation_id,
      messages: res.messages.map((m) => ({ text: m.text })),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(msg) ? 404 : err instanceof TmsApiError && err.status === 503 ? 503 : 502;
    safeLog('error', 'eval.start_failed', { status });
    return NextResponse.json({ error: status === 404 ? 'NDR not found.' : 'Could not start evaluator conversation.' }, { status });
  }
}
