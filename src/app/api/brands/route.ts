import { NextRequest, NextResponse } from 'next/server';
import { getStore } from '@/lib/store';
import { DEFAULT_BRAND_CONFIGS, GLOBAL_SAFETY_RULES } from '@/lib/config';
import { demoSession, getDemoSession, limitPublicWrite } from '@/lib/demo-session';
import type { BrandConfig, Language } from '@/lib/types';

export const dynamic = 'force-dynamic';

const VALID_TONES = ['friendly', 'formal', 'concise'] as const;
const VALID_ACTIONS = ['reattempt', 'address_update', 'prepaid', 'rto'] as const;
const VALID_LANGS: Language[] = ['en', 'hinglish', 'hi', 'ta'];

export async function GET(req: NextRequest) {
  const store = getStore();
  const session = getDemoSession(req);
  const brands = session ? await store.listBrandConfigs(session) : Object.values(DEFAULT_BRAND_CONFIGS);
  return NextResponse.json({
    brands,
    global_safety_rules: GLOBAL_SAFETY_RULES,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(req: NextRequest) {
  const denied = await limitPublicWrite(req, 'brand', 30);
  if (denied) return denied;
  let body: Partial<BrandConfig>;
  try {
    body = (await req.json()) as Partial<BrandConfig>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const brand = typeof body?.brand === 'string' ? body.brand.trim() : '';
  if (!Object.hasOwn(DEFAULT_BRAND_CONFIGS, brand)) {
    return NextResponse.json({ error: 'Select a supported sandbox brand.' }, { status: 400 });
  }

  const session = demoSession(req);
  const store = getStore();
  const existing = await store.getBrandConfig(brand, session.id);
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

  await store.saveBrandConfig(next, session.id);
  return session.respond({ brand: next, global_safety_rules: GLOBAL_SAFETY_RULES });
}
