import type { BrandConfig, Language } from './types';

export const GLOBAL_SAFETY_RULES = {
  no_messages_after_stop: true,
  mask_pii_before_llm_and_logs: true,
  forbid_refund_discount_free_promises: true,
  max_reminders: 1,
  reattempt_min_offset_days: 0,
  reattempt_max_offset_days: 3,
  allow_sunday_reattempt: false,
  allowed_slots: ['morning', 'afternoon', 'evening'] as const,
} as const;

export function getAppConfig() {
  const reminderDelayMinutes = parsePositiveInt(process.env.REMINDER_DELAY_MINUTES, 20);
  const opsHandoffDelayMinutes = parsePositiveInt(process.env.OPS_HANDOFF_DELAY_MINUTES, 20);
  const estWhatsappMsgCostInr = parseFloatOrDefault(process.env.EST_WHATSAPP_MSG_COST_INR, 0.35);
  const estInfraPerCaseInr = parseFloatOrDefault(process.env.EST_INFRA_PER_CASE_INR, 0.15);

  return {
    tmsBaseUrl: (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/+$/, ''),
    tmsApiKey: process.env.TMS_API_KEY || '',
    enableEvalHooks: (process.env.ENABLE_EVAL_HOOKS || 'false').toLowerCase() === 'true',
    reminderDelayMinutes,
    opsHandoffDelayMinutes,
    // Strict client brief default: NEVER send any message after STOP unless official clarification overrides.
    optOutSendConfirmation: (process.env.OPT_OUT_SEND_CONFIRMATION || 'false').toLowerCase() === 'true',
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    webhookSecret: process.env.WEBHOOK_SECRET || '',
    cronSecret: process.env.CRON_SECRET || '',
    opsAccessToken: process.env.OPS_ACCESS_TOKEN || '',
    estWhatsappMsgCostInr,
    estInfraPerCaseInr,
    upstashUrl: process.env.UPSTASH_REDIS_REST_URL || '',
    upstashToken: process.env.UPSTASH_REDIS_REST_TOKEN || '',
    localDbPath: process.env.LOCAL_DB_PATH || '',
    isVercelProd: process.env.VERCEL === '1',
    requireSharedRedis: (process.env.REQUIRE_SHARED_REDIS || (process.env.VERCEL === '1' ? 'true' : 'false')).toLowerCase() === 'true',
  };
}

function parsePositiveInt(val: string | undefined, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function parseFloatOrDefault(val: string | undefined, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const DEFAULT_ACTIONS: BrandConfig['allowed_actions'] = [
  'reattempt',
  'address_update',
  'prepaid',
  'rto',
];

const ALL_LANGS: Language[] = ['en', 'hinglish', 'hi', 'ta'];

export const DEFAULT_BRAND_CONFIGS: Record<string, BrandConfig> = {
  Bewakoof: {
    brand: 'Bewakoof',
    tone: 'friendly',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  boAt: {
    brand: 'boAt',
    tone: 'concise',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  Mamaearth: {
    brand: 'Mamaearth',
    tone: 'friendly',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  Plum: {
    brand: 'Plum',
    tone: 'friendly',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  Snitch: {
    brand: 'Snitch',
    tone: 'concise',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  Wakefit: {
    brand: 'Wakefit',
    tone: 'formal',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  'Sugar Cosmetics': {
    brand: 'Sugar Cosmetics',
    tone: 'friendly',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  'The Souled Store': {
    brand: 'The Souled Store',
    tone: 'friendly',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  'Lenskart Lite': {
    brand: 'Lenskart Lite',
    tone: 'formal',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
  'Bombay Shaving Co': {
    brand: 'Bombay Shaving Co',
    tone: 'concise',
    allowed_actions: [...DEFAULT_ACTIONS],
    languages: [...ALL_LANGS],
  },
};

export function getDefaultBrandConfig(brand: string): BrandConfig {
  return (
    DEFAULT_BRAND_CONFIGS[brand] || {
      brand,
      tone: 'friendly',
      allowed_actions: [...DEFAULT_ACTIONS],
      languages: [...ALL_LANGS],
    }
  );
}
