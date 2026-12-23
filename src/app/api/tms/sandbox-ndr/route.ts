import { NextRequest, NextResponse } from 'next/server';
import { allowSandboxCreate } from '@/lib/auth';
import { createSandboxTenant, TmsClient } from '@/lib/tms-client';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

/**
 * Public sandbox test-case creator for the Ops Console & simulated Web Chat.
 * Always isolates public callers onto a fresh sandbox tenant key (never touches server TMS_API_KEY)
 * and applies a lightweight per-IP rate limit.
 */
export async function POST(req: NextRequest) {
  const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
  if (!allowSandboxCreate(ip, 10)) {
    return NextResponse.json(
      { error: 'Rate limit exceeded for test case creation (max 10/min). Please wait a moment.' },
      { status: 429 },
    );
  }

  let body: { reason_code?: string; language?: string; customer_name?: string; tms_api_key?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // allow defaults
  }

  // Always isolate public test-case creation away from the server's configured TMS_API_KEY.
  let apiKey = body.tms_api_key?.trim() || '';
  let autoCreatedTenant = false;

  if (!apiKey) {
    const tenant = await createSandboxTenant('dellos-sandbox-demo');
    apiKey = tenant.api_key;
    autoCreatedTenant = true;
  }

  try {
    const client = new TmsClient({ apiKey });
    const ndr = await client.createSandboxNdr({
      reason_code: body.reason_code || 'CUSTOMER_NOT_REACHABLE',
      language: body.language || 'en',
      customer_name: body.customer_name || 'Demo Customer',
    });
    const res = await startConversationFromNdr(ndr, {
      source: 'demo',
      tmsApiKey: apiKey,
      skipIfExists: false,
    });
    return NextResponse.json(
      {
        case: sanitizeCase(res.caseRecord),
        auto_created_tenant: autoCreatedTenant,
        isolated_sandbox_tenant: true,
      },
      { status: 201 },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
