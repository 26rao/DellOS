import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { createSandboxTenant, TmsClient } from '@/lib/tms-client';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';

export const dynamic = 'force-dynamic';

/**
 * Convenience endpoint for the Ops Console / Web Chat demo:
 * creates a fresh NDR in the live TMS sandbox and opens its conversation.
 */
export async function POST(req: NextRequest) {
  let body: { reason_code?: string; language?: string; customer_name?: string; tms_api_key?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // allow defaults
  }

  const cfg = getAppConfig();
  let apiKey = body.tms_api_key?.trim() || cfg.tmsApiKey;
  let autoCreatedTenant = false;

  if (!apiKey) {
    const tenant = await createSandboxTenant('dellos-live-demo');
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
    return NextResponse.json({
      case: sanitizeCase(res.caseRecord),
      auto_created_tenant: autoCreatedTenant,
    }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
