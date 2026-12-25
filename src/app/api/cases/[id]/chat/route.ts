import { NextRequest, NextResponse } from 'next/server';
import { CaseBusyError, handleCustomerMessage } from '@/lib/orchestrator';
import { ownsDemoCase, limitPublicWrite } from '@/lib/demo-session';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!await ownsDemoCase(req, id)) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  const denied = await limitPublicWrite(req, 'demo-chat', 90);
  if (denied) return denied;
  let body: { text?: unknown };
  try {
    body = (await req.json()) as { text?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const text = typeof body?.text === 'string' ? body.text : '';
  if (!text.trim() || text.length > 2000) {
    return NextResponse.json({ error: 'Enter a message of 1–2000 characters.' }, { status: 400 });
  }
  try {
    const res = await handleCustomerMessage(id, text);
    return NextResponse.json({
      case: sanitizeCase(res.caseRecord),
      messages: res.messages,
      simulated: true,
    });
  } catch (err) {
    const busy = err instanceof CaseBusyError;
    return NextResponse.json({ error: busy ? err.message : 'Could not process message.' }, { status: busy ? 503 : 500 });
  }
}
