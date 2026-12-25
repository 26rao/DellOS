import { NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { getStore } from '@/lib/store';
import { addressProtectionConfigured } from '@/lib/address-protection';

export const dynamic = 'force-dynamic';

export async function GET() {
  const cfg = getAppConfig();
  const store = getStore();
  const storageOk = await store.ping();
  const sharedRedisConfigured = Boolean(cfg.upstashUrl && cfg.upstashToken);
  const limiterMode = sharedRedisConfigured ? 'upstash-redis' : 'local-memory';
  const healthy = storageOk && (!cfg.requireSharedRedis || sharedRedisConfigured);

  return NextResponse.json(
    {
      ok: healthy,
      service: 'dellos-ndr-rescue',
      storage_backend: store.backend,
      storage_reachable: storageOk,
      redis_rate_limiter: limiterMode,
      require_shared_redis: cfg.requireSharedRedis,
      eval_hooks_enabled: cfg.enableEvalHooks,
      address_protection_configured: addressProtectionConfigured(),
      tms_poll_configured: Boolean(cfg.tmsApiKey),
      cron_secret_configured: Boolean(cfg.cronSecret),
      webhook_secret_configured: Boolean(cfg.webhookSecret),
      demo_mode: 'public-sandbox',
      ops_auth_mode: 'session-scoped-sandbox',
      opt_out_send_confirmation: false,
      reminder_delay_minutes: cfg.reminderDelayMinutes,
      ops_handoff_delay_minutes: cfg.opsHandoffDelayMinutes,
      llm_fallback_configured: false,
      at: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 },
  );
}
