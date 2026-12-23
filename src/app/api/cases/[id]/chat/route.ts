import { NextRequest, NextResponse } from 'next/server';
import { hasChatCaseAccess } from '@/lib/auth';
import { handleCustomerMessage } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!hasChatCaseAccess(req, id)) {
    return NextResponse.json({ error: 'Not authorized for this chat session.' }, { status: 401 });
  }
  let body: { text?: unknown };
  try {
    body = (await req.json()) as { text?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) {
    return NextResponse.json({ error: 'Non-empty text is required.' }, { status: 400 });
  }
  try {
    const res = await handleCustomerMessage(id, text);
    return NextResponse.json({
      case: sanitizeCase(res.caseRecord),
      messages: res.messages,
      simulated: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: /not found/i.test(msg) ? 404 : 500 });
  }
}
