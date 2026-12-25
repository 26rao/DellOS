import { NextRequest, NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { computeMetrics } from '@/lib/metrics';
import { getDemoSession } from '@/lib/demo-session';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const store = getStore();
  const session = getDemoSession(req);
  const cases = session ? await store.listCases(session) : [];
  return NextResponse.json({
    ...computeMetrics(cases),
    storage_backend: store.backend,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
