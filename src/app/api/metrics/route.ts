import { NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { computeMetrics } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

export async function GET() {
  const store = getStore();
  const cases = await store.listCases();
  return NextResponse.json({
    ...computeMetrics(cases),
    storage_backend: store.backend,
  });
}
