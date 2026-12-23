import { NextRequest, NextResponse } from 'next/server';
import { requireOpsAuth } from '@/lib/auth';
import { getStore } from '@/lib/store';
import { GLOBAL_SAFETY_RULES } from '@/lib/config';
import type { BrandConfig, Language } from '@/lib/types';

export const dynamic = 'force-dynamic';

const VALID_TONES = ['friendly', 'formal', 'concise'] as const;
const VALID_ACTIONS = ['reattempt', 'address_update', 'prepaid', 'rto'] as const;
const VALID_LANGS: Language[] = ['en', 'hinglish', 'hi', 'ta'];

export async function GET(req: NextRequest) {
  const denied = requireOpsAuth(req);
  if (denied) return denied;
  const store = getStore();
  const brands = await store.listBrandConfigs();
  return NextResponse.json({
    brands,
    global_safety_rules: GLOBAL_SAFETY_RULES,
    note: 'Per-brand settings adjust tone, allowed actions, and languages. They can NEVER override global safety rules (STOP opt-out, PII masking, no forbidden promises, max 1 reminder, date/slot/pincode validation).',
  });
}

export async function PATCH(req: NextRequest) {
  const denied = requireOpsAuth(req);
  if (denied) return denied;
  let body: Partial<BrandConfig>;
  try {
    body = (await req.json()) as Partial<BrandConfig>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const brand = typeof body.brand === 'string' ? body.brand.trim() : '';
  if (!brand) return NextResponse.json({ error: 'brand is required.' }, { status: 400 });

  const store = getStore();
  const existing = await store.getBrandConfig(brand);
  const next: BrandConfig = {
    brand,
    tone: VALID_TONES.includes(body.tone as BrandConfig['tone']) ? (body.tone as BrandConfig['tone']) : existing.tone,
    allowed_actions: Array.isArray(body.allowed_actions)
      ? body.allowed_actions.filter((a): a is BrandConfig['allowed_actions'][number] =>
          (VALID_ACTIONS as readonly string[]).includes(a),
        )
      : existing.allowed_actions,
    languages: Array.isArray(body.languages)
      ? body.languages.filter((l): l is Language => VALID_LANGS.includes(l))
      : existing.languages,
    updated_at: new Date().toISOString(),
  };
  if (next.languages.length === 0) next.languages = ['en'];

  await store.saveBrandConfig(next);
  return NextResponse.json({ brand: next, global_safety_rules: GLOBAL_SAFETY_RULES });
}
