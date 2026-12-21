import { NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { getStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET() {
  const cfg = getAppConfig();
  const store = getStore();
  return NextResponse.json({
    ok: true,
    service: 'dellos-ndr-rescue',
    storage_backend: store.backend,
    eval_hooks_enabled: cfg.enableEvalHooks,
    tms_configured: Boolean(cfg.tmsApiKey),
    opt_out_send_confirmation: cfg.optOutSendConfirmation,
    reminder_delay_minutes: cfg.reminderDelayMinutes,
    llm_fallback_configured: Boolean(cfg.geminiApiKey || cfg.openaiApiKey),
    at: new Date().toISOString(),
  });
}
