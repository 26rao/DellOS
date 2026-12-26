import crypto from 'node:crypto';
import type { DeliverySlot, TmsNdrEvent, TmsShipment, WriteOutcomeStatus } from './types';
import { getAppConfig } from './config';
import { safeLog } from './safety';

export class TmsApiError extends Error {
  status: number;
  code?: string;
  retryAfterMs?: number;
  body?: unknown;

  constructor(message: string, status: number, opts?: { code?: string; retryAfterMs?: number; body?: unknown }) {
    super(message);
    this.name = 'TmsApiError';
    this.status = status;
    this.code = opts?.code;
    this.retryAfterMs = opts?.retryAfterMs;
    this.body = opts?.body;
  }
}

export interface PincodeCheckResult {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

export interface TmsWriteResult {
  outcome: WriteOutcomeStatus;
  shipment?: TmsShipment;
  reconciled?: boolean;
  attempts: number;
  idempotency_key: string;
  error?: string;
  error_code?: string;
  http_status?: number;
}

export interface SharedRateLimiterConfig {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export interface TmsClientOptions {
  deadlineAt?: number;
  baseUrl?: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  baseBackoffMs?: number;
  timeoutMs?: number;
  rateLimitPerMinute?: number;
  disableWaitForTests?: boolean;
  sharedRateLimiter?: SharedRateLimiterConfig | null;
}

// Atomic fixed-window 60s counter + shared Retry-After block check on Redis (zero external deps).
// Returns {1, 0} when a slot is granted, or {0, waitMs} when callers must back off.
const REDIS_RATE_LIMIT_LUA = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl and blockTtl > 0 then
  return {0, blockTtl}
end
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
end
if count > tonumber(ARGV[1]) then
  local ttl = redis.call('PTTL', KEYS[1])
  if not ttl or ttl < 50 then ttl = 250 end
  return {0, ttl}
end
return {1, 0}
`;

interface BucketState {
  timestamps: number[];
  blockedUntilMs: number;
  queue: Promise<void>;
}

const GLOBAL_BUCKETS_KEY = '__dellos_tms_rate_buckets_v1__';

function getSharedBuckets(): Map<string, BucketState> {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_BUCKETS_KEY]) {
    g[GLOBAL_BUCKETS_KEY] = new Map<string, BucketState>();
  }
  return g[GLOBAL_BUCKETS_KEY] as Map<string, BucketState>;
}

export function hashApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}

export function makeIdempotencyKey(awb: string, action: string, payload: unknown): string {
  const stable = JSON.stringify(payload ?? {}, Object.keys((payload ?? {}) as object).sort());
  const digest = crypto.createHash('sha256').update(`${awb}:${action}:${stable}`).digest('hex').slice(0, 20);
  return `dellos-${action}-${awb}-${digest}`;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TmsClient {
  private readonly deadlineAt: number;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly keyHash: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly timeoutMs: number;
  private readonly rateLimitPerMinute: number;
  private readonly disableWait: boolean;
  private readonly sharedLimiter: SharedRateLimiterConfig | null;

  constructor(opts: TmsClientOptions) {
    this.deadlineAt = opts.deadlineAt ?? Infinity;
    const cfg = getAppConfig();
    this.baseUrl = (opts.baseUrl || cfg.tmsBaseUrl).replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.keyHash = hashApiKey(opts.apiKey || 'empty');
    this.fetchImpl = opts.fetchImpl || fetch;
    this.maxRetries = opts.maxRetries ?? 4;
    this.baseBackoffMs = opts.baseBackoffMs ?? 250;
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.rateLimitPerMinute = opts.rateLimitPerMinute ?? 30;
    this.disableWait = opts.disableWaitForTests ?? false;
    this.sharedLimiter =
      opts.sharedRateLimiter !== undefined
        ? opts.sharedRateLimiter
        : cfg.upstashUrl && cfg.upstashToken
          ? { url: cfg.upstashUrl.replace(/\/+$/, ''), token: cfg.upstashToken }
          : null;
  }

  private async redisCmd<T>(args: Array<string | number>): Promise<T> {
    if (!this.sharedLimiter) throw new Error('Shared rate limiter not configured');
    const fn = this.sharedLimiter.fetchImpl || fetch;
    const res = await fn(this.sharedLimiter.url.replace(/\/+$/, ''), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.sharedLimiter.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      cache: 'no-store',
      signal: AbortSignal.timeout(this.timeRemaining(5000)),
    });
    if (!res.ok) throw new Error(`Redis rate limiter HTTP ${res.status}`);
    const body = (await res.json()) as { result: T; error?: string };
    if (body.error) throw new Error('Redis rate limiter command failed.');
    return body.result;
  }

  private getBucket(): BucketState {
    const buckets = getSharedBuckets();
    let state = buckets.get(this.keyHash);
    if (!state) {
      state = { timestamps: [], blockedUntilMs: 0, queue: Promise.resolve() };
      buckets.set(this.keyHash, state);
    }
    return state;
  }

  private timeRemaining(cap: number): number {
    const remaining = Math.min(cap, this.deadlineAt - Date.now());
    if (remaining <= 0) throw new TmsApiError('TMS request budget exceeded.', 503, { code: 'REQUEST_BUDGET_EXCEEDED' });
    return Math.max(1, Math.floor(remaining));
  }

  private async wait(ms: number): Promise<void> {
    if (ms <= 0) return;
    await sleep(this.timeRemaining(ms));
    this.timeRemaining(1);
  }

  /**
   * Shared per-API-key rate limiter (30 requests / 60s).
   * Uses atomic Upstash Redis Lua EVAL across serverless instances when configured.
   * When REQUIRE_SHARED_REDIS=true (auto-true on Vercel), FAILS CLOSED (HTTP 503)
   * instead of silently falling back to an unsafe per-instance memory limiter.
   */
  private async acquireRateSlot(): Promise<void> {
    if (this.disableWait) return;
    const requireShared = getAppConfig().requireSharedRedis;
    if (!this.sharedLimiter && requireShared) {
      throw new TmsApiError(
        'Shared Redis rate limiter is required in production (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN missing).',
        503,
        { code: 'RATE_LIMITER_UNAVAILABLE' },
      );
    }
    if (this.sharedLimiter) {
      const rlKey = `dellos:rl:${this.keyHash}`;
      const blockKey = `dellos:rl:block:${this.keyHash}`;
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const result = await this.redisCmd<unknown>([
            'EVAL',
            REDIS_RATE_LIMIT_LUA,
            2,
            rlKey,
            blockKey,
            this.rateLimitPerMinute,
            60_000,
          ]);
          if (!Array.isArray(result) || (result[0] !== 0 && result[0] !== 1)
              || !Number.isFinite(result[1]) || result[1] < 0) {
            throw new Error('Redis rate limiter returned an invalid decision.');
          }
          if (result[0] === 1) return;
          const waitMs = Math.min(10_000, Math.max(50, result[1]));
          safeLog('info', 'tms.shared_rate_limit_wait', { keyHash: this.keyHash, waitMs });
          await this.wait(waitMs);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (requireShared) {
            safeLog('error', 'tms.shared_rate_limit_unavailable', { keyHash: this.keyHash, error: msg });
            throw new TmsApiError(
              `Shared Redis rate limiter unavailable: ${msg}`,
              503,
              { code: 'RATE_LIMITER_UNAVAILABLE' },
            );
          }
          // Local dev fallback only when REQUIRE_SHARED_REDIS is false.
          safeLog('warn', 'tms.shared_rate_limit_fallback', { keyHash: this.keyHash, error: msg });
          break;
        }
      }
      if (requireShared) {
        throw new TmsApiError('Shared Redis rate limiter exhausted wait attempts.', 429, {
          code: 'RATE_LIMITED',
        });
      }
    }
    const bucket = this.getBucket();
    const run = bucket.queue.then(async () => {
      while (true) {
        const now = Date.now();
        if (bucket.blockedUntilMs > now) {
          await this.wait(bucket.blockedUntilMs - now);
          continue;
        }
        const cutoff = now - 60_000;
        bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
        if (bucket.timestamps.length < this.rateLimitPerMinute) {
          bucket.timestamps.push(now);
          return;
        }
        const waitMs = Math.max(50, bucket.timestamps[0] + 60_000 - now + 20);
        safeLog('info', 'tms.rate_limit_wait', { keyHash: this.keyHash, waitMs });
        await this.wait(waitMs);
      }
    });
    bucket.queue = run.catch(() => {});
    await run;
  }

  private async noteRetryAfter(retryAfterMs: number) {
    const bucket = this.getBucket();
    bucket.blockedUntilMs = Math.max(bucket.blockedUntilMs, Date.now() + retryAfterMs);
    if (this.sharedLimiter && retryAfterMs > 0) {
      try {
        await this.redisCmd(['SET', `dellos:rl:block:${this.keyHash}`, '1', 'PX', Math.ceil(retryAfterMs)]);
      } catch {
        // Local block remains set above.
      }
    }
  }

  private parseRetryAfterMs(headerVal: string | null): number | undefined {
    if (!headerVal) return undefined;
    const secs = Number(headerVal);
    if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
    const dt = Date.parse(headerVal);
    if (Number.isFinite(dt)) return Math.max(0, dt - Date.now());
    return undefined;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    opts?: { body?: unknown; idempotencyKey?: string; singleAttempt?: boolean },
  ): Promise<{ data: T; attempts: number }> {
    const url = `${this.baseUrl}${path}`;
    let lastErr: Error | null = null;
    const maxAttempts = opts?.singleAttempt ? 1 : this.maxRetries + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.acquireRateSlot();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeRemaining(this.timeoutMs));

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'application/json',
        };
        if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
        if (opts?.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal: controller.signal,
          cache: 'no-store',
        });
        const text = await res.text();
        clearTimeout(timer);
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = { raw: text.slice(0, 200) };
        }

        if (res.ok) {
          return { data: parsed as T, attempts: attempt };
        }

        const errObj = (parsed as { error?: { code?: string; message?: string } })?.error;
        const msg = `TMS HTTP ${res.status}`;
        const retryAfterMs = this.parseRetryAfterMs(res.headers.get('retry-after'));

        if (res.status === 429) {
          const wait = retryAfterMs ?? Math.min(8000, this.baseBackoffMs * 2 ** (attempt - 1));
          if (!this.disableWait) await this.noteRetryAfter(wait);
          lastErr = new TmsApiError(msg, 429, { code: errObj?.code || 'RATE_LIMITED', retryAfterMs: wait, body: parsed });
          safeLog('warn', 'tms.http_429', { path: path.replace(/^\/v1\/pincodes\/[^/]+$/, '/v1/pincodes/[REDACTED]'), attempt, waitMs: wait, keyHash: this.keyHash });
          if (attempt < maxAttempts) {
            if (!this.disableWait) await this.wait(wait);
            continue;
          }
          throw lastErr;
        }

        if (res.status >= 500) {
          lastErr = new TmsApiError(msg, res.status, { code: errObj?.code || 'SERVER_ERROR', body: parsed });
          safeLog('warn', 'tms.http_5xx', { path: path.replace(/^\/v1\/pincodes\/[^/]+$/, '/v1/pincodes/[REDACTED]'), status: res.status, attempt, keyHash: this.keyHash });
          if (attempt < maxAttempts) {
            const backoff = this.baseBackoffMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 80);
            if (!this.disableWait) await this.wait(Math.min(5000, backoff));
            continue;
          }
          throw lastErr;
        }

        // Definitive 4xx (do not retry)
        throw new TmsApiError(msg, res.status, { code: errObj?.code, body: parsed });
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof TmsApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          throw err;
        }
        lastErr = err instanceof Error ? err : new Error(String(err));
        safeLog('warn', 'tms.network_error', { method, attempt, keyHash: this.keyHash });
        if (attempt < maxAttempts) {
          const backoff = this.baseBackoffMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 80);
          if (!this.disableWait) await this.wait(Math.min(5000, backoff));
          continue;
        }
        throw lastErr;
      }
    }

    throw lastErr || new Error('TMS request failed');
  }

  async getNdrByAwb(awb: string): Promise<TmsNdrEvent | null> {
    const encoded = encodeURIComponent(awb);
    const { data } = await this.requestJson<{ data?: TmsNdrEvent[] }>('GET', `/v1/ndr?awb=${encoded}`);
    if (Array.isArray(data?.data) && data.data.length > 0) {
      return data.data[0];
    }
    return null;
  }

  async listOpenNdrs(opts?: { status?: 'open' | 'closed'; maxPages?: number; perPage?: number }): Promise<TmsNdrEvent[]> {
    return (await this.readOpenNdrPages(opts)).data;
  }

  async readOpenNdrPages(opts?: { status?: 'open' | 'closed'; maxPages?: number; perPage?: number; page?: number }) {
    const status = opts?.status || 'open';
    const perPage = Math.min(50, Math.max(1, opts?.perPage ?? 50));
    const maxPages = opts?.maxPages ?? 5;
    const all: TmsNdrEvent[] = [];
    let page: number | null = opts?.page ?? 1;
    let count = 0;

    while (page !== null && count < maxPages) {
      const resp: {
        data: {
          data: TmsNdrEvent[];
          page: number;
          per_page: number;
          total: number;
          next_page: number | null;
        };
      } = await this.requestJson('GET', `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`);
      const next: number | null = resp.data?.next_page;
      if (!Array.isArray(resp.data?.data) || (next !== null && (!Number.isInteger(next) || next <= page))) {
        throw new TmsApiError('TMS returned an invalid NDR page.', 502, { code: 'INVALID_NDR_PAGE' });
      }
      all.push(...resp.data.data);
      page = next;
      count++;
    }
    return { data: all, nextPage: page };
  }

  async getShipment(awb: string): Promise<TmsShipment> {
    const { data } = await this.requestJson<TmsShipment>('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
    return data;
  }

  async checkPincode(pincode: string): Promise<PincodeCheckResult> {
    const { data } = await this.requestJson<PincodeCheckResult>(
      'GET',
      `/v1/pincodes/${encodeURIComponent(pincode.trim())}`,
    );
    return data;
  }

  async registerWebhook(url: string): Promise<unknown> {
    const { data } = await this.requestJson('POST', '/v1/webhooks', { body: { url } });
    return data;
  }

  async createSandboxNdr(body: { reason_code: string; language?: string; customer_name?: string }): Promise<TmsNdrEvent> {
    const { data } = await this.requestJson<TmsNdrEvent>('POST', '/v1/sandbox/ndr', { body, singleAttempt: true });
    return data;
  }

  /**
   * Reliable idempotent write with lost-response reconciliation.
   * On any uncertain failure (timeout, dropped connection, 5xx), queries GET /v1/shipments/{awb}
   * before retrying with the SAME Idempotency-Key. If state still cannot be confirmed, returns 'uncertain'.
   */
  private async executeWrite(
    awb: string,
    action: string,
    path: string,
    body: Record<string, unknown>,
    matchesExpected: (s: TmsShipment) => boolean,
    explicitIdempotencyKey?: string,
  ): Promise<TmsWriteResult> {
    const idempotencyKey = explicitIdempotencyKey || makeIdempotencyKey(awb, action, body);
    const maxAttempts = this.maxRetries + 1;
    let lastError: string | undefined;
    let lastStatus: number | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const { data } = await this.requestJson<TmsShipment>('POST', path, {
          body,
          idempotencyKey,
          singleAttempt: true, // reconcile via GET before every retry on uncertain write
        });
        if (data?.awb !== awb || !matchesExpected(data)) {
          throw new Error('Transport system did not confirm the requested change.');
        }
        return {
          outcome: 'confirmed',
          shipment: data,
          reconciled: false,
          attempts: attempt,
          idempotency_key: idempotencyKey,
        };
      } catch (err) {
        if (err instanceof TmsApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          return {
            outcome: 'failed_definitive',
            attempts: attempt,
            idempotency_key: idempotencyKey,
            error: err.message,
            error_code: err.code,
            http_status: err.status,
          };
        }

        lastError = err instanceof Error ? err.message : String(err);
        lastStatus = err instanceof TmsApiError ? err.status : undefined;

        // Reconcile: did the write actually succeed even though the response was lost?
        try {
          const current = await this.getShipment(awb);
          if (current?.awb === awb && matchesExpected(current)) {
            safeLog('info', 'tms.write_reconciled', { awb, action, attempt, idempotencyKey });
            return {
              outcome: 'confirmed',
              shipment: current,
              reconciled: true,
              attempts: attempt,
              idempotency_key: idempotencyKey,
            };
          }
        } catch (recErr) {
          safeLog('warn', 'tms.reconcile_failed', {
            awb,
            action,
            attempt,
            status: recErr instanceof TmsApiError ? recErr.status : undefined,
          });
        }

        if (attempt < maxAttempts) {
          const backoff = this.baseBackoffMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 80);
          if (!this.disableWait) {
            try {
              await this.wait(Math.min(4000, backoff));
            } catch {
              break;
            }
          }
        }
      }
    }

    safeLog('error', 'tms.write_uncertain', { awb, action, idempotencyKey, lastStatus });
    return {
      outcome: 'uncertain',
      attempts: maxAttempts,
      idempotency_key: idempotencyKey,
      error: lastError || 'Write response lost and shipment state could not be confirmed.',
      http_status: lastStatus,
    };
  }

  scheduleReattempt(
    awb: string,
    payload: { date: string; slot: DeliverySlot; note?: string },
    idempotencyKey?: string,
  ) {
    const semanticKey = idempotencyKey || makeIdempotencyKey(awb, 'reattempt', { date: payload.date, slot: payload.slot });
    return this.executeWrite(
      awb,
      'reattempt',
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      { date: payload.date, slot: payload.slot, note: payload.note || 'Customer confirmed via DellOS NDR Rescue' },
      (s) =>
        s.status === 'REATTEMPT_SCHEDULED' &&
        s.next_attempt?.date === payload.date &&
        s.next_attempt?.slot === payload.slot,
      semanticKey,
    );
  }

  updateAddress(
    awb: string,
    payload: { line1: string; landmark: string; city: string; pincode: string },
    idempotencyKey?: string,
  ) {
    return this.executeWrite(
      awb,
      'address',
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      payload,
      (s) =>
        s.address?.pincode === payload.pincode &&
        s.address?.line1?.trim().toLowerCase() === payload.line1.trim().toLowerCase() &&
        s.address?.landmark?.trim().toLowerCase() === payload.landmark.trim().toLowerCase() &&
        s.address?.city?.trim().toLowerCase() === payload.city.trim().toLowerCase(),
      idempotencyKey,
    );
  }

  switchToPrepaid(awb: string, idempotencyKey?: string) {
    return this.executeWrite(
      awb,
      'prepaid',
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      { mode: 'prepaid' },
      (s) => s.payment_mode === 'PREPAID_PENDING' || s.payment_mode === 'PREPAID',
      idempotencyKey,
    );
  }

  confirmRto(awb: string, reason = 'customer_refused', idempotencyKey?: string) {
    return this.executeWrite(
      awb,
      'rto',
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      { reason },
      (s) => s.status === 'RTO_CONFIRMED',
      idempotencyKey,
    );
  }

  optOut(awb: string, idempotencyKey?: string) {
    return this.executeWrite(
      awb,
      'optout',
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      {},
      (s) => s.opted_out === true,
      idempotencyKey,
    );
  }
}

export async function createSandboxTenant(name = 'dellos-ndr-rescue', baseUrl?: string) {
  const url = `${(baseUrl || getAppConfig().tmsBaseUrl).replace(/\/+$/, '')}/v1/sandbox/tenants`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new TmsApiError('Mock TMS tenant provisioning failed.', res.status);
  const data = (await res.json()) as { tenant_id: string; api_key: string; ndr_events: number } | null;
  if (typeof data?.api_key !== 'string' || !data.api_key.trim()) {
    throw new TmsApiError('Mock TMS did not provide a sandbox credential.', 502);
  }
  return data;
}
