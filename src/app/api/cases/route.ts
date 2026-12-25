import { NextRequest, NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { isCronAuthorized } from '@/lib/auth';
import { demoSession, getDemoSession } from '@/lib/demo-session';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';
import type { TmsNdrEvent } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const store = getStore();
  const sp = req.nextUrl.searchParams;
  const session = getDemoSession(req);
  let cases = session ? await store.listCases(session) : [];

  const status = sp.get('status') || '';
  const reason = sp.get('reason') || '';
  const language = sp.get('language') || '';
  const brand = sp.get('brand') || '';
  const attention = sp.get('attention') === 'true';
  const q = (sp.get('q') || '').trim().toLowerCase();

  if (status) cases = cases.filter((c) => c.status === status);
  if (reason) cases = cases.filter((c) => c.reason_code === reason);
  if (language) cases = cases.filter((c) => c.language === language);
  if (brand) cases = cases.filter((c) => c.brand === brand);
  if (attention) {
    cases = cases.filter((c) =>
      ['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN'].includes(c.status) || c.human_takeover,
    );
  }
  if (q) {
    cases = cases.filter(
      (c) =>
        c.awb.toLowerCase().includes(q) ||
        c.ndr_id.toLowerCase().includes(q) ||
        c.customer_name.toLowerCase().includes(q) ||
        c.brand.toLowerCase().includes(q) ||
        c.address?.city?.toLowerCase().includes(q),
    );
  }

  return demoSession(req).respond({
    cases: cases.map(sanitizeCase),
    total: cases.length,
    storage_backend: store.backend,
  });
}

export async function POST(req: NextRequest) {
  if (!isCronAuthorized(req)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  let body: { ndr?: TmsNdrEvent };
  try {
    body = (await req.json()) as { ndr?: TmsNdrEvent; tms_api_key?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  if (!body.ndr?.awb || !body.ndr?.ndr_id) {
    return NextResponse.json({ error: 'ndr object with awb and ndr_id is required.' }, { status: 400 });
  }
  const res = await startConversationFromNdr(body.ndr, {
    source: 'webhook',
  });
  return NextResponse.json({ case: sanitizeCase(res.caseRecord) }, { status: 201 });
}
