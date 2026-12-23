import { NextRequest, NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { getAuthorizedChatCaseIds, getOpsAuthStatus, requireOpsAuth } from '@/lib/auth';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';
import type { TmsNdrEvent } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const mineOnly = sp.get('scope') === 'mine';
  const store = getStore();
  let cases;

  if (mineOnly && !getOpsAuthStatus(req).authenticated) {
    const allowedIds = new Set(getAuthorizedChatCaseIds(req));
    if (allowedIds.size === 0) {
      return NextResponse.json({ cases: [], total: 0, scope: 'mine' });
    }
    const all = await store.listCases();
    cases = all.filter((c) => allowedIds.has(c.conversation_id));
  } else {
    const denied = requireOpsAuth(req);
    if (denied) return denied;
    cases = await store.listCases();
  }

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

  return NextResponse.json({
    cases: cases.map(sanitizeCase),
    total: cases.length,
    storage_backend: store.backend,
  });
}

export async function POST(req: NextRequest) {
  const denied = requireOpsAuth(req);
  if (denied) return denied;
  let body: { ndr?: TmsNdrEvent; tms_api_key?: string };
  try {
    body = (await req.json()) as { ndr?: TmsNdrEvent; tms_api_key?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  if (!body.ndr?.awb || !body.ndr?.ndr_id) {
    return NextResponse.json({ error: 'ndr object with awb and ndr_id is required.' }, { status: 400 });
  }
  const res = await startConversationFromNdr(body.ndr, {
    source: 'demo',
    tmsApiKey: body.tms_api_key,
    skipIfExists: false,
  });
  return NextResponse.json({ case: sanitizeCase(res.caseRecord) }, { status: 201 });
}
