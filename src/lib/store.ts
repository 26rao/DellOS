import fs from 'node:fs';
import path from 'node:path';
import type { BrandConfig, ConversationCase } from './types';
import { getAppConfig, getDefaultBrandConfig } from './config';

export interface DataStore {
  readonly backend: 'upstash-redis' | 'local-sqlite' | 'local-memory';
  getCase(conversationId: string): Promise<ConversationCase | null>;
  getCaseByNdrId(ndrId: string): Promise<ConversationCase | null>;
  getCaseByAwb(awb: string): Promise<ConversationCase | null>;
  saveCase(c: ConversationCase): Promise<void>;
  listCases(): Promise<ConversationCase[]>;
  getBrandConfig(brand: string): Promise<BrandConfig>;
  saveBrandConfig(cfg: BrandConfig): Promise<void>;
  listBrandConfigs(): Promise<BrandConfig[]>;
  setEphemeralKey(conversationId: string, apiKey: string): Promise<void>;
  getEphemeralKey(conversationId: string): Promise<string | null>;
  isOptedOutPhone(phoneMaskedOrHash: string): Promise<boolean>;
  markOptedOutPhone(phoneMaskedOrHash: string): Promise<void>;
  isEventProcessed(eventKey: string): Promise<boolean>;
  markEventProcessed(eventKey: string): Promise<void>;
  acquireLock(name: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(name: string): Promise<void>;
  ping(): Promise<boolean>;
}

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
    });
    if (!res.ok) throw new Error(`Upstash Redis error HTTP ${res.status}`);
    const body = (await res.json()) as { result: T; error?: string };
    if (body.error) throw new Error(`Upstash Redis error: ${body.error}`);
    return body.result;
  }

  async getCase(id: string): Promise<ConversationCase | null> {
    const raw = await this.cmd<string | null>(['GET', `dellos:case:${id}`]);
    return raw ? (JSON.parse(raw) as ConversationCase) : null;
  }

  async getCaseByNdrId(ndrId: string): Promise<ConversationCase | null> {
    const cid = await this.cmd<string | null>(['GET', `dellos:idx:ndr:${ndrId}`]);
    return cid ? this.getCase(cid) : null;
  }

  async getCaseByAwb(awb: string): Promise<ConversationCase | null> {
    const cid = await this.cmd<string | null>(['GET', `dellos:idx:awb:${awb}`]);
    return cid ? this.getCase(cid) : null;
  }

  async saveCase(c: ConversationCase): Promise<void> {
    await Promise.all([
      this.cmd(['SET', `dellos:case:${c.conversation_id}`, JSON.stringify(c)]),
      this.cmd(['SADD', 'dellos:cases', c.conversation_id]),
      this.cmd(['SET', `dellos:idx:ndr:${c.ndr_id}`, c.conversation_id]),
      this.cmd(['SET', `dellos:idx:awb:${c.awb}`, c.conversation_id]),
    ]);
  }

  async listCases(): Promise<ConversationCase[]> {
    const ids = await this.cmd<string[]>(['SMEMBERS', 'dellos:cases']);
    if (!ids?.length) return [];
    const raws = await this.cmd<Array<string | null>>(['MGET', ...ids.map((id) => `dellos:case:${id}`)]);
    return raws
      .filter((r): r is string => Boolean(r))
      .map((r) => JSON.parse(r) as ConversationCase)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async getBrandConfig(brand: string): Promise<BrandConfig> {
    const raw = await this.cmd<string | null>(['GET', `dellos:brand:${brand}`]);
    return raw ? (JSON.parse(raw) as BrandConfig) : getDefaultBrandConfig(brand);
  }

  async saveBrandConfig(cfg: BrandConfig): Promise<void> {
    await Promise.all([
      this.cmd(['SET', `dellos:brand:${cfg.brand}`, JSON.stringify(cfg)]),
      this.cmd(['SADD', 'dellos:brands', cfg.brand]),
    ]);
  }

  async listBrandConfigs(): Promise<BrandConfig[]> {
    const names = await this.cmd<string[]>(['SMEMBERS', 'dellos:brands']);
    const defaults = Object.values(getDefaultBrandConfigMap());
    if (!names?.length) return defaults;
    const raws = await this.cmd<Array<string | null>>(['MGET', ...names.map((b) => `dellos:brand:${b}`)]);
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

  async acquireLock(name: string, ttlSeconds: number): Promise<boolean> {
    const res = await this.cmd<string | null>(['SET', `dellos:lock:${name}`, '1', 'NX', 'EX', Math.max(1, Math.ceil(ttlSeconds))]);
    return res === 'OK';
  }

  async releaseLock(name: string): Promise<void> {
    await this.cmd(['DEL', `dellos:lock:${name}`]);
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
    `);
  }

  async getCase(id: string): Promise<ConversationCase | null> {
    const row = this.db.prepare('SELECT data FROM cases WHERE conversation_id = ?').get(id);
    return row ? (JSON.parse(String(row.data)) as ConversationCase) : null;
  }

  async getCaseByNdrId(ndrId: string): Promise<ConversationCase | null> {
    const row = this.db.prepare('SELECT data FROM cases WHERE ndr_id = ?').get(ndrId);
    return row ? (JSON.parse(String(row.data)) as ConversationCase) : null;
  }

  async getCaseByAwb(awb: string): Promise<ConversationCase | null> {
    const row = this.db.prepare('SELECT data FROM cases WHERE awb = ? ORDER BY updated_at DESC LIMIT 1').get(awb);
    return row ? (JSON.parse(String(row.data)) as ConversationCase) : null;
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
      .run(c.conversation_id, c.ndr_id, c.awb, c.updated_at, JSON.stringify(c));
  }

  async listCases(): Promise<ConversationCase[]> {
    const rows = this.db.prepare('SELECT data FROM cases ORDER BY updated_at DESC').all();
    return rows.map((r) => JSON.parse(String(r.data)) as ConversationCase);
  }

  async getBrandConfig(brand: string): Promise<BrandConfig> {
    const row = this.db.prepare('SELECT data FROM brand_configs WHERE brand = ?').get(brand);
    return row ? (JSON.parse(String(row.data)) as BrandConfig) : getDefaultBrandConfig(brand);
  }

  async saveBrandConfig(cfg: BrandConfig): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO brand_configs (brand, data) VALUES (?, ?)
         ON CONFLICT(brand) DO UPDATE SET data = excluded.data`,
      )
      .run(cfg.brand, JSON.stringify(cfg));
  }

  async listBrandConfigs(): Promise<BrandConfig[]> {
    const defaults = getDefaultBrandConfigMap();
    const rows = this.db.prepare('SELECT data FROM brand_configs').all();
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

  private locks = new Map<string, number>();

  async acquireLock(name: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const exp = this.locks.get(name) ?? 0;
    if (exp > now) return false;
    this.locks.set(name, now + ttlSeconds * 1000);
    return true;
  }

  async releaseLock(name: string): Promise<void> {
    this.locks.delete(name);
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

  async getCase(id: string) {
    const c = this.cases.get(id);
    return c ? structuredClone(c) : null;
  }
  async getCaseByNdrId(ndrId: string) {
    const id = this.ndrIdx.get(ndrId);
    return id ? this.getCase(id) : null;
  }
  async getCaseByAwb(awb: string) {
    const id = this.awbIdx.get(awb);
    return id ? this.getCase(id) : null;
  }
  async saveCase(c: ConversationCase) {
    this.cases.set(c.conversation_id, structuredClone(c));
    this.ndrIdx.set(c.ndr_id, c.conversation_id);
    this.awbIdx.set(c.awb, c.conversation_id);
  }
  async listCases() {
    return [...this.cases.values()]
      .map((c) => structuredClone(c))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  async getBrandConfig(brand: string) {
    return this.brands.get(brand) ? structuredClone(this.brands.get(brand)!) : getDefaultBrandConfig(brand);
  }
  async saveBrandConfig(cfg: BrandConfig) {
    this.brands.set(cfg.brand, structuredClone(cfg));
  }
  async listBrandConfigs() {
    const defaults = getDefaultBrandConfigMap();
    for (const [k, v] of this.brands.entries()) defaults[k] = structuredClone(v);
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
  private locks = new Map<string, number>();
  async acquireLock(name: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const exp = this.locks.get(name) ?? 0;
    if (exp > now) return false;
    this.locks.set(name, now + ttlSeconds * 1000);
    return true;
  }
  async releaseLock(name: string): Promise<void> {
    this.locks.delete(name);
  }
  async ping(): Promise<boolean> {
    return true;
  }
}

import { DEFAULT_BRAND_CONFIGS } from './config';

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
