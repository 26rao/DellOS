import { NextRequest, NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { CaseBusyError, sendOperatorMessage, setHumanTakeover } from '@/lib/orchestrator';
import { ownsDemoCase, limitPublicWrite } from '@/lib/demo-session';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!await ownsDemoCase(req, id)) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  const store = getStore();
  const c = await store.getCase(id);
  if (!c) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  return NextResponse.json({ case: sanitizeCase(c, true) }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!await ownsDemoCase(req, id)) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  const denied = await limitPublicWrite(req, 'operator', 60);
  if (denied) return denied;
  let body: {
    action?: 'takeover' | 'release' | 'operator_message';
    text?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  if (!body?.action) return NextResponse.json({ error: 'An operator action is required.' }, { status: 400 });
  const operatorName = 'Ops Desk';

  try {
    if (body.action === 'takeover') {
      const updated = await setHumanTakeover(id, true, operatorName);
      if (!updated) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
      return NextResponse.json({ case: sanitizeCase(updated, true) }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (body.action === 'release') {
      const updated = await setHumanTakeover(id, false, operatorName);
      if (!updated) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
      return NextResponse.json({ case: sanitizeCase(updated, true) }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (body.action === 'operator_message') {
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000) {
        return NextResponse.json({ error: 'Non-empty text required.' }, { status: 400 });
      }
      const updated = await sendOperatorMessage(id, body.text, operatorName);
      if (!updated) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
      return NextResponse.json({ case: sanitizeCase(updated, true) }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    return NextResponse.json({ error: 'Unsupported action.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof CaseBusyError ? err.message : 'Operator action could not be applied.' },
      { status: err instanceof CaseBusyError ? 503 : 409 },
    );
  }
}
