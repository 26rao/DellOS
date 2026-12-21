import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { handleCustomerMessage } from '@/lib/orchestrator';
import { safeLog } from '@/lib/safety';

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

  const text = typeof body.text === 'string' ? body.text : '';
  if (!id || !text.trim()) {
    return NextResponse.json({ error: 'Conversation id and non-empty "text" are required.' }, { status: 400 });
  }

  try {
    const res = await handleCustomerMessage(id, text);
    // Exact contract: {"messages": [{"text": "..."}]}
    return NextResponse.json({
      messages: res.messages.map((m) => ({ text: m.text })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeLog('error', 'eval.message_failed', { conversation_id: id, error: msg });
    const status = /not found/i.test(msg) ? 404 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
