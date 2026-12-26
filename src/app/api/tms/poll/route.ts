import { NextRequest, NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { isCronAuthorized } from '@/lib/auth';
import { TmsApiError } from '@/lib/tms-client';
import { safeLog } from '@/lib/safety';
import { pollTmsOpenNdrs } from '@/lib/orchestrator';
import { demoSession, limitPublicWrite } from '@/lib/demo-session';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const cfg = getAppConfig();
  let body: { api_key?: string; max_pages?: number; per_page?: number } = {};
  try {
    body = ((await req.json()) ?? {}) as typeof body;
  } catch {
    // allow empty body to use env TMS_API_KEY (protected by CRON_SECRET in prod)
  }

  const userSuppliedKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
  // Never let public demo callers spend quota on the server's configured TMS_API_KEY.
  if (!userSuppliedKey) {
    if (!req.headers.get('authorization')) {
      return NextResponse.json({
        code: 'sandbox_key_required',
        error: 'Enter a disposable mock TMS tenant key from the sandbox. A blank field cannot import cases.',
      }, { status: 401 });
    }
    if (!cfg.cronSecret) {
      return NextResponse.json(
        { error: 'CRON_SECRET is required for server-key polling in production. Provide your own sandbox key to poll manually.' },
        { status: 503 },
      );
    }
    if (!isCronAuthorized(req)) {
      return NextResponse.json({ error: 'Unauthorized for server-key polling. Provide a sandbox key or CRON_SECRET.' }, { status: 401 });
    }
  }

  if (userSuppliedKey) {
    const denied = await limitPublicWrite(req, 'demo-poll', 6);
    if (denied) return denied;
  }
  const session = userSuppliedKey ? demoSession(req) : undefined;
  try {
    const result = await pollTmsOpenNdrs({
      apiKey: userSuppliedKey || undefined,
      demoSessionId: session?.id,
      maxPages: Math.min(5, Math.max(1, body.max_pages ?? 1)),
      perPage: Math.min(50, Math.max(1, body.per_page ?? 20)),
    });
    return session ? session.respond(result) : NextResponse.json(result);
  } catch (err) {
    const failure = err instanceof TmsApiError ? err : null;
    safeLog('warn', 'tms.poll_failed', { status: failure?.status, browser_import: Boolean(session) });
    const reply = (status: number, code: string, error: string) => session
      ? session.respond({ code, error }, status)
      : NextResponse.json({ code, error }, { status });
    if (failure?.status === 401 || failure?.status === 403) {
      return reply(failure.status, 'sandbox_key_rejected',
        'The mock TMS rejected this key. Use the tenant key issued by the mock TMS sandbox.');
    }
    if (failure?.status === 429 || failure?.code === 'REQUEST_BUDGET_EXCEEDED') {
      const limited = failure.status === 429;
      const retry = reply(limited ? 429 : 503, 'sandbox_wait_before_retry', limited
        ? 'This tenant has reached its TMS request limit. Wait a minute and retry.'
        : 'The mock TMS did not finish in time. Wait a moment and retry. Saved cases will be deduplicated.');
      if (limited) retry.headers.set('Retry-After', String(Math.max(1, Math.ceil((failure.retryAfterMs ?? 60_000) / 1000))));
      return retry;
    }
    if (failure?.code === 'INVALID_NDR_PAGE') {
      return reply(502, 'sandbox_feed_invalid',
        'The mock TMS returned an incomplete page. Retry the import. Saved cases will be deduplicated.');
    }
    if (failure?.code === 'RATE_LIMITER_UNAVAILABLE') {
      return reply(503, 'sandbox_budget_unavailable', 'DellOS could not check the TMS request budget. Wait a moment and retry.');
    }
    return reply(502, 'sandbox_import_unavailable',
      'DellOS could not finish importing from the mock TMS. Wait a moment and retry. Saved cases will be deduplicated.');
  }
}
