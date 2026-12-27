import { NextRequest, NextResponse } from 'next/server';
import { demoSession, getDemoSession, limitPublicWrite } from '@/lib/demo-session';
import { startConversationFromNdr } from '@/lib/orchestrator';
import { safeLog } from '@/lib/safety';
import { exampleLimit, selectSandboxExamples } from '@/lib/sandbox-examples';
import { getStore } from '@/lib/store';
import { createSandboxTenant, TmsApiError, TmsClient } from '@/lib/tms-client';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  // Next exposes an empty HTTP POST as a body stream too. Reject advertised bodies without reading them.
  const length = req.headers.get('content-length');
  if (req.nextUrl.search || req.headers.has('transfer-encoding') || (length !== null && length !== '0')
      || (length === null && req.headers.has('content-type'))) {
    return NextResponse.json({ error: 'Load examples without sending any data.' }, { status: 400 });
  }
  const denied = await limitPublicWrite(req, 'sandbox-examples', 6, 30);
  if (denied) return denied;
  const session = demoSession(req);
  if (!getDemoSession(req)) {
    return session.respond({ error: 'Sandbox session started. Retry in this browser.' }, 428);
  }
  const store = getStore();
  const scope = `sandbox-examples:${session.id}`;
  const startedAt = Date.now();
  let token: string | null = null;
  let stage = 'storage';
  try {
    token = await store.acquireLock(scope, 120);
    if (!token) return session.respond({ error: 'Examples are already loading in this session. Wait a moment, then check again.' }, 409);
    const existing = (await store.listCases(session.id)).filter((c) => c.sandbox_example);
    if (existing.length >= exampleLimit || (existing.length && await store.isEventProcessed(scope))) {
      return session.respond({ count: existing.length, added: 0 });
    }
    let apiKey = await store.getEphemeralKey(scope);
    if (!apiKey) {
      // Losing the tenant reference mid-import cannot safely be repaired with a different tenant.
      if (existing.length) return session.respond({ error: 'The example tenant expired. Saved cases remain in this session. Open a new browser session to load fresh examples.' }, 410);
      stage = 'tenant';
      apiKey = (await createSandboxTenant('dellos-judge-examples')).api_key;
      stage = 'storage';
      await store.setEphemeralKey(scope, apiKey);
    }
    stage = 'feed';
    const client = new TmsClient({ apiKey, deadlineAt: startedAt + 25_000 });
    const events = await client.listOpenNdrs({ maxPages: 2, perPage: 20 });
    const selected = selectSandboxExamples(events, existing);
    if (!selected.length && !existing.length) {
      return session.respond({ error: 'No usable open examples were returned. Wait a moment, then retry.' }, 502);
    }
    stage = 'import';
    let added = 0;
    for (const [index, ndr] of selected.entries()) {
      if (Date.now() > startedAt + 40_000) {
        return session.respond({ error: 'The example import is taking longer than expected. Retry to continue without duplicating saved cases.' }, 503);
      }
      const result = await startConversationFromNdr(ndr, {
        source: 'demo', demoSessionId: session.id, tmsApiKey: apiKey,
        sandboxExample: existing.length === 0 && selected.length > 1 && index === 0 ? 'takeover' : 'waiting',
      });
      if (!result.deduplicated) added++;
    }
    await store.markEventProcessed(scope);
    return session.respond({ count: existing.length + added, added });
  } catch (err) {
    const status = err instanceof TmsApiError ? err.status : undefined;
    safeLog('warn', 'sandbox.examples_failed', { stage, upstream_status: status });
    const error = stage === 'tenant' ? 'The mock TMS could not start an isolated example tenant. Wait a moment, then retry.'
      : status === 429 ? 'The mock TMS request limit was reached. Wait a minute, then retry.'
      : 'DellOS could not finish loading examples. Retry to keep saved cases and continue the import.';
    return session.respond({ error }, status === 429 ? 429 : 503);
  } finally {
    if (token) await store.releaseLock(scope, token).catch(() => safeLog('warn', 'sandbox.examples_lock_release_failed'));
  }
}
