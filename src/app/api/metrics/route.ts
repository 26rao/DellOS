import { NextRequest, NextResponse } from 'next/server';
import { requireOpsAuth } from '@/lib/auth';
import { getStore } from '@/lib/store';
import { computeMetrics } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const denied = requireOpsAuth(req);
  if (denied) return denied;
  const store = getStore();
  const cases = await store.listCases();
  return NextResponse.json({
    ...computeMetrics(cases),
    storage_backend: store.backend,
  });
}
