import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handleCustomerMessage, startConversationFromNdr } from '../src/lib/orchestrator';
import { getStore, setStoreForTests } from '../src/lib/store';
import type { ConversationCase } from '../src/lib/types';

const now = new Date('2026-12-24T09:00:00Z');

function worker(db: string) {
  const child = fork('tests/case-worker.ts', [], {
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, LOCAL_DB_PATH: db },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  type IPC = { ready?: string; call?: string; done?: boolean; error?: string; result?: { action?: string } };
  const events: IPC[] = [];
  child.on('message', (event: IPC) => {
    events.push(event);
    if (event.call) delay(500).then(() => child.connected && child.send({ release: true }));
  });
  async function waitFor(field: keyof IPC) {
    for (let attempts = 0; attempts < 250; attempts++) {
      const event = events.find((entry) => entry.error || field in entry);
      if (event) {
        assert.ifError(event.error);
        return event;
      }
      await delay(20);
    }
    throw new Error(`Worker did not report ${field}.`);
  }
  return { child, events, waitFor };
}

test('Separate processes serialize duplicate confirmations, intent pivots, and STOP versus a due reminder', { timeout: 25_000 }, async (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'dellos-workers-'));
  const localDbBefore = process.env.LOCAL_DB_PATH;
  const previousAddressKey = process.env.ADDRESS_DATA_KEY;
  const db = path.join(scratch, 'concurrency.sqlite');
  process.env.LOCAL_DB_PATH = db;
  process.env.ADDRESS_DATA_KEY = randomBytes(32).toString('base64');
  setStoreForTests(null);
  const store = getStore();
  const workers: ReturnType<typeof worker>[] = [];
  t.after(async () => {
    await Promise.all(workers.map(({ child }) => child.exitCode !== null ? undefined : new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill();
    })));
    if (localDbBefore === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = localDbBefore;
    if (previousAddressKey === undefined) delete process.env.ADDRESS_DATA_KEY;
    else process.env.ADDRESS_DATA_KEY = previousAddressKey;
    setStoreForTests(null);
    try { rmSync(scratch, { recursive: true }); } catch { /* Windows may hold the SQLite handle until Node exits. */ }
  });

  async function makeCase(): Promise<ConversationCase> {
    const id = randomUUID();
    const { caseRecord } = await startConversationFromNdr({
      ndr_id: id, awb: `SB-${id}`, brand: 'Fixture Brand', reason_code: 'CUSTOMER_NOT_REACHABLE',
      courier_remark: '', attempted_at: '2026-12-24T08:30:00Z', attempt_no: 1, payment_mode: 'COD',
      cod_amount: 320, customer: { name: 'Sandbox', preferred_language: 'en', phone: '' },
      address: { line1: 'Synthetic', landmark: '', city: 'Mumbai', pincode: '400013' }, items: [],
    }, { source: 'eval', tmsApiKey: 'concurrency-fixture', now: new Date('2026-12-24T08:30:00Z') });
    return caseRecord;
  }

  async function pair(id: string, first: string, barrier: string, second?: string) {
    const a = worker(db);
    const b = worker(db);
    workers.push(a, b);
    for (const w of [a, b]) assert.equal((await w.waitFor('ready')).ready, store.backend);
    a.child.send({ id, text: first });
    assert.equal((await a.waitFor('call')).call, barrier);
    b.child.send({ id, text: second });
    await a.waitFor('done');
    const done = await b.waitFor('done');
    const calls = [...a.events, ...b.events].flatMap((event) => event.call ? [event.call] : []);
    return { calls, result: done.result, record: (await store.getCase(id))! };
  }

  const reattempt = await makeCase();
  await handleCustomerMessage(reattempt.conversation_id, 'Please try tomorrow morning', { now });
  const duplicate = await pair(reattempt.conversation_id, 'Yes, correct', 'reattempt', 'Yes, correct');
  assert.deepEqual(duplicate.calls, ['reattempt']);
  assert.equal(duplicate.record.messages.filter((m) => m.role === 'customer').length, 3);
  assert.equal(duplicate.record.status, 'RESOLVED_REATTEMPT');

  const pivot = await makeCase();
  await handleCustomerMessage(pivot.conversation_id, 'I want to cancel this order', { now });
  const changed = await pair(pivot.conversation_id,
    'Please change my address to Flat 9, Fictional Court, near Sample Library, pincode 400013',
    '400013', 'Yes, correct');
  assert.deepEqual(changed.calls, ['400013']);
  assert.equal(changed.record.pending_action?.type, 'address_update');
  assert.ok(changed.record.timeline.some((entry) => entry.event === 'STALE_CONFIRMATION_HELD'));

  const stopped = await makeCase();
  const race = await pair(stopped.conversation_id, 'STOP', 'opt-out');
  assert.equal(race.result?.action, 'skipped');
  assert.equal(race.record.status, 'OPTED_OUT');
  assert.equal(race.record.messages.filter((m) => m.role === 'agent').length, 1);
});

test('SQLite keeps legacy evaluator rows when the same NDR enters the scheduler queue', async (t) => {
  if (process.env.UPSTASH_REDIS_REST_URL) return t.skip('This checks legacy SQLite records.');
  const dir = mkdtempSync(path.join(tmpdir(), 'dellos-legacy-'));
  const previous = process.env.LOCAL_DB_PATH;
  const dbPath = path.join(dir, 'legacy.sqlite');
  process.env.LOCAL_DB_PATH = dbPath;
  setStoreForTests(null);
  t.after(() => {
    if (previous === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous;
    setStoreForTests(null);
    try { rmSync(dir, { recursive: true }); } catch { /* The process closes its SQLite handle at exit. */ }
  });

  const ndr = {
    ndr_id: 'NDR-LEGACY', awb: 'AWB-LEGACY', brand: 'Sandbox', reason_code: 'CUSTOMER_NOT_REACHABLE',
    attempt_no: 1, payment_mode: 'COD', cod_amount: 100, items: [],
    customer: { name: 'Sandbox', preferred_language: 'en', phone: '' },
    address: { line1: 'Synthetic', landmark: '', city: 'Mumbai', pincode: '400013' },
  };
  const old = await startConversationFromNdr(ndr, { source: 'eval', skipIfExists: false });
  const db = new DatabaseSync(dbPath);
  db.prepare('UPDATE cases SET ndr_id = ? WHERE conversation_id = ?').run(ndr.ndr_id, old.caseRecord.conversation_id);
  db.close();
  const first = await startConversationFromNdr(ndr, { source: 'poll' });
  const repeated = await startConversationFromNdr(ndr, { source: 'poll' });
  assert.equal(first.deduplicated, false);
  assert.equal(repeated.deduplicated, true);
  assert.equal(repeated.caseRecord.conversation_id, first.caseRecord.conversation_id);
  assert.equal((await getStore().getCase(old.caseRecord.conversation_id))?.source, 'eval');
});
