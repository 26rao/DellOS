import crypto from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { NextResponse as Res } from 'next/server';
import { getAppConfig } from './config';

export const OPS_COOKIE_NAME = 'dellos_ops_session';
export const CHAT_COOKIE_NAME = 'dellos_chat_cases';
const SESSION_TTL_SEC = 12 * 60 * 60; // 12 hours

// ponytail: derives HMAC key from configured secret (or random per-process fallback in local dev without OPS_ACCESS_TOKEN).
// In production on Vercel, OPS_ACCESS_TOKEN is mandatory so cookie verification works across serverless instances.
const EPHEMERAL_DEV_KEY = crypto.randomBytes(32).toString('hex');

function getSigningKey(): string {
  const cfg = getAppConfig();
  const base = cfg.opsAccessToken || cfg.cronSecret || EPHEMERAL_DEV_KEY;
  return crypto.createHash('sha256').update(`dellos-session-v1:${base}`).digest('hex');
}

function sha256(val: string): Buffer {
  return crypto.createHash('sha256').update(val).digest();
}

export function safeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function signPayload(payloadB64: string): string {
  return crypto.createHmac('sha256', getSigningKey()).update(payloadB64).digest('base64url');
}

function verifySignedToken(token: string | undefined | null): Record<string, unknown> | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expected = signPayload(payloadB64);
  if (!safeTokenEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof parsed.exp === 'number' && parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function createOpsSessionToken(): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ kind: 'ops', exp: Date.now() + SESSION_TTL_SEC * 1000, n: crypto.randomBytes(8).toString('hex') }),
  ).toString('base64url');
  return `${payloadB64}.${signPayload(payloadB64)}`;
}

export function getOpsAuthStatus(req: NextRequest): {
  mode: 'protected' | 'unconfigured-prod-blocked' | 'unconfigured-local';
  required: boolean;
  configured: boolean;
  authenticated: boolean;
} {
  const cfg = getAppConfig();
  if (!cfg.opsAccessToken) {
    if (cfg.isVercelProd) {
      return { mode: 'unconfigured-prod-blocked', required: true, configured: false, authenticated: false };
    }
    return { mode: 'unconfigured-local', required: false, configured: false, authenticated: true };
  }

  // Allow server-to-server Bearer header OR HttpOnly session cookie.
  const authHeader = req.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ') && safeTokenEqual(authHeader.slice(7).trim(), cfg.opsAccessToken)) {
    return { mode: 'protected', required: true, configured: true, authenticated: true };
  }
  const cookieVal = req.cookies.get(OPS_COOKIE_NAME)?.value;
  const parsed = verifySignedToken(cookieVal);
  return {
    mode: 'protected',
    required: true,
    configured: true,
    authenticated: parsed?.kind === 'ops',
  };
}

/**
 * Guard helper for Ops Console API routes. Returns null when authorized, or a 401/503 NextResponse.
 */
export function requireOpsAuth(req: NextRequest): NextResponse | null {
  const status = getOpsAuthStatus(req);
  if (status.authenticated) return null;
  if (status.mode === 'unconfigured-prod-blocked') {
    return Res.json(
      { error: 'OPS_ACCESS_TOKEN is not configured on this production deployment.' },
      { status: 503 },
    );
  }
  return Res.json({ error: 'Ops sign-in required.' }, { status: 401 });
}

export function isProdCookieSecure(): boolean {
  return getAppConfig().isVercelProd;
}

// --- Scoped per-case cookie for unauthenticated simulated /chat sessions (never exposes other customers' cases) ---

export function getAuthorizedChatCaseIds(req: NextRequest): string[] {
  const parsed = verifySignedToken(req.cookies.get(CHAT_COOKIE_NAME)?.value);
  if (parsed?.kind !== 'chat' || !Array.isArray(parsed.ids)) return [];
  return parsed.ids.filter((x): x is string => typeof x === 'string').slice(-15);
}

export function hasChatCaseAccess(req: NextRequest, conversationId: string): boolean {
  if (getOpsAuthStatus(req).authenticated) return true;
  return getAuthorizedChatCaseIds(req).includes(conversationId);
}

export function appendChatCaseCookie(req: NextRequest, res: NextResponse, conversationId: string) {
  const existing = getAuthorizedChatCaseIds(req);
  const next = [...new Set([...existing, conversationId])].slice(-15);
  const payloadB64 = Buffer.from(
    JSON.stringify({ kind: 'chat', ids: next, exp: Date.now() + SESSION_TTL_SEC * 1000 }),
  ).toString('base64url');
  res.cookies.set(CHAT_COOKIE_NAME, `${payloadB64}.${signPayload(payloadB64)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProdCookieSecure(),
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });
}

export function setOpsSessionCookie(res: NextResponse) {
  res.cookies.set(OPS_COOKIE_NAME, createOpsSessionToken(), {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProdCookieSecure(),
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });
}

export function clearOpsSessionCookie(res: NextResponse) {
  res.cookies.set(OPS_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProdCookieSecure(),
    path: '/',
    maxAge: 0,
  });
}
