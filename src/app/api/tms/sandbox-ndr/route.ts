import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { demoSession, getDemoSession, limitPublicWrite } from '@/lib/demo-session';
import { createSandboxTenant, TmsApiError, TmsClient } from '@/lib/tms-client';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { safeLog, sanitizeCase } from '@/lib/safety';
import { getStore } from '@/lib/store';
import type { ConversationCase } from '@/lib/types';

export const dynamic = 'force-dynamic';

const unconfirmed = {
  code: 'sandbox_creation_unconfirmed',
  error: 'The mock TMS did not confirm creation. Check the case queue or check this attempt again. DellOS will not send another create request for it.',
};

export async function POST(req: NextRequest) {
  const denied = await limitPublicWrite(req, 'sandbox-create', 10, 40);
  if (denied) return denied;

  const requestKey = req.headers.get('Idempotency-Key');
  if (requestKey !== null && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestKey)) {
    return NextResponse.json({ error: 'Invalid test case request. Reload the workspace and try again.' }, { status: 400 });
  }
  const session = demoSession(req);
  if (requestKey && !getDemoSession(req)) {
    // Establish ownership before creating anything, so a dropped first response can be retried safely.
    return session.respond({ code: 'sandbox_session_required', error: 'Sandbox session started. Retry the same request.' }, 428);
  }
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const conversationId = 'conv_' + createHash('sha256')
    .update(`${session.id}:${requestKey?.toLowerCase() ?? randomUUID()}`).digest('hex').slice(0, 32);
  const attempt = `sandbox-create:${conversationId}`;
  const store = getStore();
  const replyCase = (c: ConversationCase) => session.respond({
    case: sanitizeCase(c),
    auto_created_tenant: true,
    isolated_sandbox_tenant: true,
  }, 201);
  let stage: 'storage' | 'tenant' | 'case' | 'save' = 'storage';
  let token: string | null = null;

  try {
    token = await store.acquireLock(attempt, 180);
    if (!token) return session.respond({
      code: 'sandbox_creation_pending', error: 'This test case is still being created. Wait a moment and check the same attempt again.',
    }, 409);

    const existing = await store.getCase(conversationId, true);
    if (existing?.demo_session_id === session.id) return replyCase(existing);
    if (await store.isEventProcessed(attempt)) return session.respond(unconfirmed, 409);

    // Each attempt uses a fresh isolated tenant. A tenant failure cannot have created a shipment.
    stage = 'tenant';
    const { api_key: apiKey } = await createSandboxTenant('dellos-sandbox-demo');
    const client = new TmsClient({ apiKey, deadlineAt: Date.now() + 30_000 });
    stage = 'storage';
    // The upstream sandbox create endpoint has no verified replay contract.
    await store.markEventProcessed(attempt);
    stage = 'case';
    const ndr = await client.createSandboxNdr({
      reason_code: typeof body?.reason_code === 'string' && body.reason_code ? body.reason_code : 'CUSTOMER_NOT_REACHABLE',
      language: typeof body?.language === 'string' && body.language ? body.language : 'en',
      customer_name: typeof body?.customer_name === 'string' ? body.customer_name.trim().slice(0, 60) || 'Demo Customer' : 'Demo Customer',
    });
    if (!ndr?.awb || !ndr?.ndr_id) throw new Error('Invalid mock TMS case response.');
    stage = 'save';
    const { caseRecord } = await startConversationFromNdr(ndr, {
      source: 'demo', demoSessionId: session.id, tmsApiKey: apiKey, conversationId,
    });
    return replyCase(caseRecord);
  } catch (err) {
    safeLog('warn', 'sandbox.creation_failed', {
      stage,
      upstream_status: err instanceof TmsApiError ? err.status : undefined,
      timed_out: err instanceof Error && ['TimeoutError', 'AbortError'].includes(err.name),
    });
    if (stage === 'tenant') return session.respond({
      code: 'sandbox_tenant_unavailable',
      error: 'The mock TMS could not start an isolated sandbox. No test case was created. Wait a moment, then retry.',
    }, 502);
    if (stage === 'storage') return session.respond({
      code: 'sandbox_storage_unavailable', error: 'DellOS could not reach case storage. Wait a moment, then retry this request.',
    }, 503);
    return session.respond(unconfirmed, 502);
  } finally {
    if (token) await store.releaseLock(attempt, token).catch(() => safeLog('warn', 'sandbox.lock_release_failed'));
  }
}
