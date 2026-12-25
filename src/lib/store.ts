import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BrandConfig, ConversationCase } from './types';
import { getAppConfig, getDefaultBrandConfig } from './config';
import { decodeCase, encodeCase } from './address-protection';

export interface DataStore {
  readonly backend: 'upstash-redis' | 'local-sqlite' | 'local-memory';
  getCase(conversationId: string, projectionOnly?: boolean): Promise<ConversationCase | null>;
  getCaseByNdrId(ndrId: string): Promise<ConversationCase | null>;
  getCaseByAwb(awb: string): Promise<ConversationCase | null>;
  saveCase(c: ConversationCase): Promise<void>;
  listCases(demoSessionId?: string): Promise<ConversationCase[]>;
  getBrandConfig(brand: string, demoSessionId?: string): Promise<BrandConfig>;
  saveBrandConfig(cfg: BrandConfig, demoSessionId?: string): Promise<void>;
  listBrandConfigs(demoSessionId?: string): Promise<BrandConfig[]>;
  setEphemeralKey(conversationId: string, apiKey: string): Promise<void>;
  getEphemeralKey(conversationId: string): Promise<string | null>;
  isOptedOutPhone(phoneMaskedOrHash: string): Promise<boolean>;
  markOptedOutPhone(phoneMaskedOrHash: string): Promise<void>;
  isEventProcessed(eventKey: string): Promise<boolean>;
  markEventProcessed(eventKey: string): Promise<void>;
  acquireLock(name: string, ttlSeconds: number): Promise<string | null>;
  releaseLock(name: string, token: string): Promise<void>;
  takeRateSlot(name: string, limit: number, windowSeconds: number): Promise<boolean>;
  getPollPage(key: string): Promise<number>;
  setPollPage(key: string, page: number): Promise<void>;
  ping(): Promise<boolean>;
}

export function scopedKey(id: string, demoSessionId?: string): string {
  return demoSessionId ? `demo:${demoSessionId}:${id}` : id;
}

function ndrStorageId(c: ConversationCase): string {
  // Evaluator requests start independent runs. Leave the intake index to poll/webhook/demo.
  return c.source === 'eval'
    ? `eval:${c.conversation_id}:${c.ndr_id}`
    : `intake:${scopedKey(c.ndr_id, c.demo_session_id)}`;
}

const releaseLockScript = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
const rateSlotScript = `
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used >= tonumber(ARGV[1]) then return 0 end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
return 1
`;

// --- Upstash Redis REST adapter (zero-dependency, safe across Vercel serverless instances) ---

class UpstashStore implements DataStore {
  readonly backend = 'upstash-redis' as const;
  private readonly url: string;
  private readonly token: string;

  constructor(url: string, token: string) {
    this.url = url.replace(/\/+$/, '');
    this.token = token;
  }

  private async cmd<T = unknown>(args: Array<string | number>): Promise<T> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Upstash Redis error HTTP ${res.status}`);
    const body = (await res.json()) as { result: T; error?: string };
    if (body.error) throw new Error('Upstash Redis command failed.');
    return body.result;
  }

  async getCase(id: string, projectionOnly = false): Promise<ConversationCase | null> {
    const raw = await this.cmd<string | null>(['GET', `dellos:case:${id}`]);
    const c = raw ? JSON.parse(raw) as ConversationCase : null;
    return c && !projectionOnly ? decodeCase(c) : c;
  }

  async getCaseByNdrId(ndrId: string): Promise<ConversationCase | null> {
    const [indexed, legacy] = await this.cmd<Array<string | null>>([
      'MGET', `dellos:idx:ndr:intake:${ndrId}`, `dellos:idx:ndr:${ndrId}`,
    ]);
    const cid = indexed ?? legacy;
    return cid ? this.getCase(cid) : null;
  }

  async getCaseByAwb(awb: string): Promise<ConversationCase | null> {
    const cid = await this.cmd<string | null>(['GET', `dellos:idx:awb:${awb}`]);
    return cid ? this.getCase(cid) : null;
  }

  async saveCase(c: ConversationCase): Promise<void> {
    await this.cmd(['EVAL', `
      redis.call('SET', KEYS[1], ARGV[1])
      redis.call('SADD', KEYS[2], ARGV[2])
      if KEYS[2] ~= KEYS[3] then redis.call('SADD', KEYS[3], ARGV[2]) end
      redis.call('SET', KEYS[4], ARGV[2])
      redis.call('SET', KEYS[5], ARGV[2])
      return 1
    `, 5,
    `dellos:case:${c.conversation_id}`, 'dellos:cases', c.demo_session_id ? `dellos:cases:${c.demo_session_id}` : 'dellos:cases',
    `dellos:idx:ndr:${ndrStorageId(c)}`, `dellos:idx:awb:${scopedKey(c.awb, c.demo_session_id)}`,
    JSON.stringify(encodeCase(c)), c.conversation_id]);
  }

  async listCases(demoSessionId?: string): Promise<ConversationCase[]> {
    const ids = await this.cmd<string[]>(['SMEMBERS', demoSessionId ? `dellos:cases:${demoSessionId}` : 'dellos:cases']);
    if (!ids?.length) return [];
    const raws: Array<string | null> = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      raws.push(...await this.cmd<Array<string | null>>(['MGET', ...ids.slice(offset, offset + 100).map((id) => `dellos:case:${id}`)]));
    }
    return raws
      .filter((r): r is string => Boolean(r))
      .map((r) => JSON.parse(r) as ConversationCase)
      .filter((c) => !demoSessionId || c.demo_session_id === demoSessionId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async getBrandConfig(brand: string, demoSessionId?: string): Promise<BrandConfig> {
    const raw = await this.cmd<string | null>(['GET', `dellos:brand:${scopedKey(brand, demoSessionId)}`]);
    return raw ? (JSON.parse(raw) as BrandConfig) : getDefaultBrandConfig(brand);
  }

  async saveBrandConfig(cfg: BrandConfig, demoSessionId?: string): Promise<void> {
    await Promise.all([
      this.cmd(['SET', `dellos:brand:${scopedKey(cfg.brand, demoSessionId)}`, JSON.stringify(cfg)]),
      this.cmd(['SADD', scopedKey('dellos:brands', demoSessionId), cfg.brand]),
    ]);
  }

  async listBrandConfigs(demoSessionId?: string): Promise<BrandConfig[]> {
    const names = await this.cmd<string[]>(['SMEMBERS', scopedKey('dellos:brands', demoSessionId)]);
    const defaults = Object.values(getDefaultBrandConfigMap());
    if (!names?.length) return defaults;
    const raws = await this.cmd<Array<string | null>>(['MGET', ...names.map((b) => `dellos:brand:${scopedKey(b, demoSessionId)}`)]);
    const map = new Map(defaults.map((d) => [d.brand, d]));
    for (const r of raws) {
      if (r) {
        const parsed = JSON.parse(r) as BrandConfig;
        map.set(parsed.brand, parsed);
      }
    }
    return [...map.values()].sort((a, b) => a.brand.localeCompare(b.brand));
  }

  async setEphemeralKey(conversationId: string, apiKey: string): Promise<void> {
    // Store short-lived eval session key with 24h TTL; never exposed by any GET API.
    await this.cmd(['SET', `dellos:evalkey:${conversationId}`, apiKey, 'EX', 86400]);
  }

  async getEphemeralKey(conversationId: string): Promise<string | null> {
    return this.cmd<string | null>(['GET', `dellos:evalkey:${conversationId}`]);
  }

  async isOptedOutPhone(key: string): Promise<boolean> {
    const v = await this.cmd<number>(['SISMEMBER', 'dellos:optouts', key]);
    return v === 1;
  }

  async markOptedOutPhone(key: string): Promise<void> {
    await this.cmd(['SADD', 'dellos:optouts', key]);
  }

  async isEventProcessed(eventKey: string): Promise<boolean> {
    const v = await this.cmd<number>(['SISMEMBER', 'dellos:events', eventKey]);
    return v === 1;
  }

  async markEventProcessed(eventKey: string): Promise<void> {
    await this.cmd(['SADD', 'dellos:events', eventKey]);
  }

  async acquireLock(name: string, ttlSeconds: number): Promise<string | null> {
    const token = randomUUID();
    const res = await this.cmd<string | null>(['SET', `dellos:lock:${name}`, token, 'NX', 'EX', ttlSeconds]);
    return res === 'OK' ? token : null;
  }

  async releaseLock(name: string, token: string): Promise<void> {
    await this.cmd(['EVAL', releaseLockScript, 1, `dellos:lock:${name}`, token]);
  }

  async takeRateSlot(name: string, limit: number, windowSeconds: number): Promise<boolean> {
    return (await this.cmd<number>(['EVAL', rateSlotScript, 1, `dellos:public-rate:${name}`, limit, windowSeconds])) === 1;
  }

  async getPollPage(key: string): Promise<number> {
    return Number(await this.cmd<string | null>(['GET', `dellos:poll-page:${key}`])) || 1;
  }

  async setPollPage(key: string, page: number): Promise<void> {
    await this.cmd(['SET', `dellos:poll-page:${key}`, page]);
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.cmd<string>(['PING']);
      return res === 'PONG';
    } catch {
      return false;
    }
  }
}

// --- Local SQLite adapter using Node 24 built-in node:sqlite (zero external deps!) ---

type SqliteDbLike = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
  };
};

class LocalSqliteStore implements DataStore {
  readonly backend = 'local-sqlite' as const;
  private readonly db: SqliteDbLike;
  private readonly keys = new Map<string, string>();

  constructor(db: SqliteDbLike) {
    this.db = db;
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS cases (
        conversation_id TEXT PRIMARY KEY,
        ndr_id TEXT UNIQUE,
        awb TEXT,
        updated_at TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cases_awb ON cases(awb);
      CREATE TABLE IF NOT EXISTS brand_configs (
        brand TEXT PRIMARY KEY,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS optouts (
        phone_hash TEXT PRIMARY KEY,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS processed_events (
        event_key TEXT PRIMARY KEY,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS eval_keys (
        conversation_id TEXT PRIMARY KEY,
        api_key TEXT NOT NULL,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS job_locks (
        name TEXT PRIMARY KEY, token TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS poll_pages (key TEXT PRIMARY KEY, page INTEGER NOT NULL);
    `);
  }

  async getCase(id: string, projectionOnly = false): Promise<ConversationCase | null> {
    const row = this.db.prepare('SELECT data FROM cases WHERE conversation_id = ?').get(id);
    const c = row ? JSON.parse(String(row.data)) as ConversationCase : null;
    return c && !projectionOnly ? decodeCase(c) : c;
  }

  async getCaseByNdrId(ndrId: string): Promise<ConversationCase | null> {
    const indexed = `intake:${ndrId}`;
    const row = this.db.prepare(
      'SELECT data FROM cases WHERE ndr_id IN (?, ?) ORDER BY ndr_id = ? DESC LIMIT 1',
    ).get(indexed, ndrId, indexed);
    return row ? decodeCase(JSON.parse(String(row.data)) as ConversationCase) : null;
  }

  async getCaseByAwb(awb: string): Promise<ConversationCase | null> {
    const row = this.db.prepare('SELECT data FROM cases WHERE awb = ? ORDER BY updated_at DESC LIMIT 1').get(awb);
    return row ? decodeCase(JSON.parse(String(row.data)) as ConversationCase) : null;
  }

  async saveCase(c: ConversationCase): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO cases (conversation_id, ndr_id, awb, updated_at, data)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET
           ndr_id = excluded.ndr_id,
           awb = excluded.awb,
           updated_at = excluded.updated_at,
           data = excluded.data`,
      )
      .run(c.conversation_id, ndrStorageId(c), scopedKey(c.awb, c.demo_session_id), c.updated_at, JSON.stringify(encodeCase(c)));
  }

  async listCases(demoSessionId?: string): Promise<ConversationCase[]> {
    const rows = demoSessionId
      ? this.db.prepare("SELECT data FROM cases WHERE json_extract(data, '$.demo_session_id') = ? ORDER BY updated_at DESC").all(demoSessionId)
      : this.db.prepare('SELECT data FROM cases ORDER BY updated_at DESC').all();
    return rows.map((r) => JSON.parse(String(r.data)) as ConversationCase);
  }

  async getBrandConfig(brand: string, demoSessionId?: string): Promise<BrandConfig> {
    const row = this.db.prepare('SELECT data FROM brand_configs WHERE brand = ?').get(scopedKey(brand, demoSessionId));
    return row ? (JSON.parse(String(row.data)) as BrandConfig) : getDefaultBrandConfig(brand);
  }

  async saveBrandConfig(cfg: BrandConfig, demoSessionId?: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO brand_configs (brand, data) VALUES (?, ?)
         ON CONFLICT(brand) DO UPDATE SET data = excluded.data`,
      )
      .run(scopedKey(cfg.brand, demoSessionId), JSON.stringify(cfg));
  }

  async listBrandConfigs(demoSessionId?: string): Promise<BrandConfig[]> {
    const defaults = getDefaultBrandConfigMap();
    const rows = demoSessionId
      ? this.db.prepare('SELECT data FROM brand_configs WHERE brand GLOB ?').all(scopedKey('*', demoSessionId))
      : this.db.prepare("SELECT data FROM brand_configs WHERE brand NOT GLOB 'demo:*'").all();
    for (const r of rows) {
      const parsed = JSON.parse(String(r.data)) as BrandConfig;
      defaults[parsed.brand] = parsed;
    }
    return Object.values(defaults).sort((a, b) => a.brand.localeCompare(b.brand));
  }

  async setEphemeralKey(conversationId: string, apiKey: string): Promise<void> {
    this.keys.set(conversationId, apiKey);
    this.db
      .prepare(
        `INSERT INTO eval_keys (conversation_id, api_key, created_at) VALUES (?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET api_key = excluded.api_key`,
      )
      .run(conversationId, apiKey, new Date().toISOString());
  }

  async getEphemeralKey(conversationId: string): Promise<string | null> {
    const mem = this.keys.get(conversationId);
    if (mem) return mem;
    const row = this.db.prepare('SELECT api_key FROM eval_keys WHERE conversation_id = ?').get(conversationId);
    return row ? String(row.api_key) : null;
  }

  async isOptedOutPhone(key: string): Promise<boolean> {
    const row = this.db.prepare('SELECT phone_hash FROM optouts WHERE phone_hash = ?').get(key);
    return Boolean(row);
  }

  async markOptedOutPhone(key: string): Promise<void> {
    this.db
      .prepare('INSERT OR IGNORE INTO optouts (phone_hash, created_at) VALUES (?, ?)')
      .run(key, new Date().toISOString());
  }

  async isEventProcessed(eventKey: string): Promise<boolean> {
    const row = this.db.prepare('SELECT event_key FROM processed_events WHERE event_key = ?').get(eventKey);
    return Boolean(row);
  }

  async markEventProcessed(eventKey: string): Promise<void> {
    this.db
      .prepare('INSERT OR IGNORE INTO processed_events (event_key, created_at) VALUES (?, ?)')
      .run(eventKey, new Date().toISOString());
  }

  async acquireLock(name: string, ttlSeconds: number): Promise<string | null> {
    const now = Date.now();
    const token = randomUUID();
    const row = this.db.prepare(`
      INSERT INTO job_locks (name, token, expires) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET token = excluded.token, expires = excluded.expires
      WHERE job_locks.expires <= ? RETURNING token
    `).get(name, token, now + ttlSeconds * 1000, now);
    return row ? token : null;
  }

  async releaseLock(name: string, token: string): Promise<void> {
    this.db.prepare('DELETE FROM job_locks WHERE name = ? AND token = ?').run(name, token);
  }

  async takeRateSlot(name: string, limit: number, windowSeconds: number): Promise<boolean> {
    return takeLocalRateSlot(name, limit, windowSeconds);
  }

  async getPollPage(key: string): Promise<number> {
    return Number(this.db.prepare('SELECT page FROM poll_pages WHERE key = ?').get(key)?.page) || 1;
  }

  async setPollPage(key: string, page: number): Promise<void> {
    this.db.prepare('INSERT INTO poll_pages VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET page = excluded.page').run(key, page);
  }

  async ping(): Promise<boolean> {
    return true;
  }
}

// --- In-memory fallback (for read-only serverless without Redis; clearly flagged on /api/health) ---

export class MemoryStore implements DataStore {
  readonly backend = 'local-memory' as const;
  private cases = new Map<string, ConversationCase>();
  private ndrIdx = new Map<string, string>();
  private awbIdx = new Map<string, string>();
  private brands = new Map<string, BrandConfig>();
  private evalKeys = new Map<string, string>();
  private optouts = new Set<string>();
  private events = new Set<string>();

  async getCase(id: string, projectionOnly = false) {
    const c = structuredClone(this.cases.get(id) ?? null);
    return c && !projectionOnly ? decodeCase(c) : c;
  }
  async getCaseByNdrId(ndrId: string) {
    const id = this.ndrIdx.get(`intake:${ndrId}`) ?? this.ndrIdx.get(ndrId);
    return id ? this.getCase(id) : null;
  }
  async getCaseByAwb(awb: string) {
    const id = this.awbIdx.get(awb);
    return id ? this.getCase(id) : null;
  }
  async saveCase(c: ConversationCase) {
    this.cases.set(c.conversation_id, structuredClone(encodeCase(c)));
    this.ndrIdx.set(ndrStorageId(c), c.conversation_id);
    this.awbIdx.set(scopedKey(c.awb, c.demo_session_id), c.conversation_id);
  }
  async listCases(demoSessionId?: string) {
    return [...this.cases.values()]
      .filter((c) => !demoSessionId || c.demo_session_id === demoSessionId)
      .map((c) => structuredClone(c))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  async getBrandConfig(brand: string, demoSessionId?: string) {
    const cfg = this.brands.get(scopedKey(brand, demoSessionId));
    return cfg ? structuredClone(cfg) : getDefaultBrandConfig(brand);
  }
  async saveBrandConfig(cfg: BrandConfig, demoSessionId?: string) {
    this.brands.set(scopedKey(cfg.brand, demoSessionId), structuredClone(cfg));
  }
  async listBrandConfigs(demoSessionId?: string) {
    const defaults = getDefaultBrandConfigMap();
    for (const [key, cfg] of this.brands.entries()) {
      if (key === scopedKey(cfg.brand, demoSessionId)) defaults[cfg.brand] = structuredClone(cfg);
    }
    return Object.values(defaults).sort((a, b) => a.brand.localeCompare(b.brand));
  }
  async setEphemeralKey(conversationId: string, apiKey: string) {
    this.evalKeys.set(conversationId, apiKey);
  }
  async getEphemeralKey(conversationId: string) {
    return this.evalKeys.get(conversationId) ?? null;
  }
  async isOptedOutPhone(key: string) {
    return this.optouts.has(key);
  }
  async markOptedOutPhone(key: string) {
    this.optouts.add(key);
  }
  async isEventProcessed(eventKey: string) {
    return this.events.has(eventKey);
  }
  async markEventProcessed(eventKey: string) {
    this.events.add(eventKey);
  }
  private locks = new Map<string, { expires: number; token: string }>();
  private pollPages = new Map<string, number>();
  async acquireLock(name: string, ttlSeconds: number): Promise<string | null> {
    const now = Date.now();
    if ((this.locks.get(name)?.expires ?? 0) > now) return null;
    const token = randomUUID();
    this.locks.set(name, { expires: now + ttlSeconds * 1000, token });
    return token;
  }
  async releaseLock(name: string, token: string): Promise<void> {
    if (this.locks.get(name)?.token === token) this.locks.delete(name);
  }

  async takeRateSlot(name: string, limit: number, windowSeconds: number): Promise<boolean> {
    return takeLocalRateSlot(name, limit, windowSeconds);
  }

  async getPollPage(key: string): Promise<number> {
    return this.pollPages.get(key) ?? 1;
  }

  async setPollPage(key: string, page: number): Promise<void> {
    this.pollPages.set(key, page);
  }
  async ping(): Promise<boolean> {
    return true;
  }
}

import { DEFAULT_BRAND_CONFIGS } from './config';

const localRateSlots = new Map<string, { count: number; expires: number }>();
function takeLocalRateSlot(name: string, limit: number, windowSeconds: number): boolean {
  const now = Date.now();
  for (const [key, slot] of localRateSlots) {
    if (slot.expires <= now) localRateSlots.delete(key);
  }
  const slot = localRateSlots.get(name) ?? { count: 0, expires: now + windowSeconds * 1000 };
  if (slot.count >= limit) return false;
  slot.count++;
  localRateSlots.set(name, slot);
  return true;
}

function getDefaultBrandConfigMap(): Record<string, BrandConfig> {
  const copy: Record<string, BrandConfig> = {};
  for (const [k, v] of Object.entries(DEFAULT_BRAND_CONFIGS)) {
    copy[k] = structuredClone(v);
  }
  return copy;
}

const GLOBAL_STORE_KEY = '__dellos_data_store_v1__';

export function getStore(): DataStore {
  const g = globalThis as Record<string, unknown>;
  if (g[GLOBAL_STORE_KEY]) return g[GLOBAL_STORE_KEY] as DataStore;

  const cfg = getAppConfig();
  let store: DataStore;

  if (cfg.upstashUrl && cfg.upstashToken) {
    store = new UpstashStore(cfg.upstashUrl, cfg.upstashToken);
  } else {
    try {
      // Dynamic require so bundlers don't fail if node:sqlite is absent on an older runtime.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDbLike };
      const dbPath = cfg.localDbPath || path.join(process.cwd(), 'data', 'dellos.db');
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      store = new LocalSqliteStore(new DatabaseSync(dbPath));
    } catch {
      store = new MemoryStore();
    }
  }

  g[GLOBAL_STORE_KEY] = store;
  return store;
}

export function setStoreForTests(store: DataStore | null) {
  const g = globalThis as Record<string, unknown>;
  g[GLOBAL_STORE_KEY] = store;
}
