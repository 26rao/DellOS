import { NextRequest, NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { hasChatCaseAccess, requireOpsAuth } from '@/lib/auth';
import { sendOperatorMessage, setHumanTakeover } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!hasChatCaseAccess(req, id)) {
    return NextResponse.json({ error: 'Not authorized to view this case.' }, { status: 401 });
  }
  const store = getStore();
  const c = await store.getCase(id);
  if (!c) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  return NextResponse.json({ case: sanitizeCase(c) });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const denied = requireOpsAuth(req);
  if (denied) return denied;
  const { id } = await context.params;
  let body: {
    action?: 'takeover' | 'release' | 'operator_message';
    operator_name?: string;
    text?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const operatorName = (body.operator_name || 'Ops Desk').trim();

  try {
    if (body.action === 'takeover') {
      const updated = await setHumanTakeover(id, true, operatorName);
      if (!updated) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
      return NextResponse.json({ case: sanitizeCase(updated) });
    }
    if (body.action === 'release') {
      const updated = await setHumanTakeover(id, false, operatorName);
      if (!updated) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
      return NextResponse.json({ case: sanitizeCase(updated) });
    }
    if (body.action === 'operator_message') {
      if (!body.text?.trim()) {
        return NextResponse.json({ error: 'Non-empty text required.' }, { status: 400 });
      }
      const updated = await sendOperatorMessage(id, body.text, operatorName);
      if (!updated) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
      return NextResponse.json({ case: sanitizeCase(updated) });
    }
    return NextResponse.json({ error: 'Unsupported action.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 409 },
    );
  }
}
