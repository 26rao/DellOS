import { NextRequest, NextResponse } from 'next/server';
import { requireOpsAuth } from '@/lib/auth';
import { processCaseReminder } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const denied = requireOpsAuth(req);
  if (denied) return denied;
  const { id } = await context.params;
  let force = true;
  try {
    const body = (await req.json()) as { force?: boolean };
    if (typeof body.force === 'boolean') force = body.force;
  } catch {
    // default force=true when invoked manually from ops console
  }
  const res = await processCaseReminder(id, { force });
  if (!res.caseRecord) return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  return NextResponse.json({
    action: res.action,
    reason: res.reason,
    case: sanitizeCase(res.caseRecord),
  });
}
