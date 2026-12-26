import { NextRequest, NextResponse } from 'next/server';
import { AddressReviewChangedError, CaseBusyError, handleCustomerMessage } from '@/lib/orchestrator';
import { AddressDataUnavailableError } from '@/lib/address-protection';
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
  let body: { text?: unknown; address_revision?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const text = typeof body?.text === 'string' ? body.text : '';
  if (!text.trim() || text.length > 2000) {
    return NextResponse.json({ error: 'Enter a message of 1–2000 characters.' }, { status: 400 });
  }
  try {
    const revision = typeof body?.address_revision === 'string' && body.address_revision.length <= 160
      ? body.address_revision : undefined;
    const res = await handleCustomerMessage(id, text, { addressRevision: revision });
    const safe = sanitizeCase(res.caseRecord, true);
    return NextResponse.json({
      case: safe,
      messages: res.messages.length ? safe.messages.slice(-res.messages.length).map(({ text }) => ({ text })) : [],
      simulated: true,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const retry = err instanceof CaseBusyError || err instanceof AddressDataUnavailableError;
    const changed = err instanceof AddressReviewChangedError;
    return NextResponse.json({ error: retry || changed ? err.message : 'Could not process message.' },
      { status: changed ? 409 : retry ? 503 : 500, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
