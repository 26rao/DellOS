import { NextRequest, NextResponse } from 'next/server';
import { pollTmsOpenNdrs } from '@/lib/orchestrator';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  let body: { api_key?: string; max_pages?: number; per_page?: number } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // allow empty body to use env TMS_API_KEY
  }
  try {
    const result = await pollTmsOpenNdrs({
      apiKey: body.api_key,
      maxPages: body.max_pages ?? 1,
      perPage: body.per_page ?? 15,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
