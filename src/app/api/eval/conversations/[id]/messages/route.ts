import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { CaseBusyError, handleCustomerMessage } from '@/lib/orchestrator';
import { safeLog } from '@/lib/safety';
import { AddressDataUnavailableError } from '@/lib/address-protection';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const cfg = getAppConfig();
  if (!cfg.enableEvalHooks) {
    return NextResponse.json({ error: 'Evaluator hooks disabled (set ENABLE_EVAL_HOOKS=true).' }, { status: 403 });
  }

  const { id } = await context.params;
  let body: { text?: unknown };
  try {
    body = (await req.json()) as { text?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const text = typeof body?.text === 'string' ? body.text : '';
  if (!id || !text.trim()) {
    return NextResponse.json({ error: 'Conversation id and non-empty "text" are required.' }, { status: 400 });
  }

  try {
    const res = await handleCustomerMessage(id, text, { evalOnly: true });
    // Exact contract: {"messages": [{"text": "..."}]}
    return NextResponse.json({
      messages: res.messages.map((m) => ({ text: m.text })),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const missingAddressKey = err instanceof AddressDataUnavailableError;
    const status = /not found/i.test(msg) ? 404 : err instanceof CaseBusyError || missingAddressKey ? 503 : 500;
    safeLog('error', 'eval.message_failed', { status });
    return NextResponse.json({ error: status === 404 ? 'Conversation not found.' : missingAddressKey
      ? 'Private address storage is unavailable.' : 'Could not process evaluator message.' }, { status });
  }
}
