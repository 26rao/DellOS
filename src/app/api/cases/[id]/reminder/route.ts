import { NextRequest, NextResponse } from 'next/server';
import { CaseBusyError, processCaseReminder } from '@/lib/orchestrator';
import { ownsDemoCase, limitPublicWrite } from '@/lib/demo-session';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!await ownsDemoCase(req, id)) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  const denied = await limitPublicWrite(req, 'demo-reminder', 30);
  if (denied) return denied;
  let force = true;
  try {
    const body = (await req.json()) as { force?: boolean };
    if (typeof body.force === 'boolean') force = body.force;
  } catch {
    // default force=true when invoked manually from ops console
  }
  try {
    const res = await processCaseReminder(id, { force });
    if (!res.caseRecord) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
    return NextResponse.json({ action: res.action, reason: res.reason, case: sanitizeCase(res.caseRecord) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof CaseBusyError ? err.message : 'Could not process reminder.' }, { status: 503 });
  }
}
