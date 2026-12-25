import { NextRequest, NextResponse } from 'next/server';
import { demoSession, limitPublicWrite } from '@/lib/demo-session';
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
  const denied = await limitPublicWrite(req, 'sandbox-create', 10, 40);
  if (denied) return denied;

  let body: { reason_code?: string; language?: string; customer_name?: string } = {};
  try {
    body = ((await req.json()) ?? {}) as typeof body;
  } catch {
    // allow defaults
  }

  // Always isolate public test-case creation away from the server's configured TMS_API_KEY.
  const session = demoSession(req);
  try {
    const { api_key: apiKey } = await createSandboxTenant('dellos-sandbox-demo');
    const client = new TmsClient({ apiKey, deadlineAt: Date.now() + 30_000 });
    const ndr = await client.createSandboxNdr({
      reason_code: body.reason_code || 'CUSTOMER_NOT_REACHABLE',
      language: body.language || 'en',
      customer_name: typeof body.customer_name === 'string' ? body.customer_name.trim().slice(0, 60) || 'Demo Customer' : 'Demo Customer',
    });
    const res = await startConversationFromNdr(ndr, {
      source: 'demo',
      demoSessionId: session.id,
      tmsApiKey: apiKey,
      skipIfExists: false,
    });
    return session.respond(
      {
        case: sanitizeCase(res.caseRecord),
        auto_created_tenant: true,
        isolated_sandbox_tenant: true,
      },
      201,
    );
  } catch (err) {
    return NextResponse.json({ error: 'The mock TMS could not create a test case. Please retry.' }, { status: 502 });
  }
}
