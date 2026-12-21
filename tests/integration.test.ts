import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, setStoreForTests } from '../src/lib/store';
import { TmsClient, makeIdempotencyKey } from '../src/lib/tms-client';
import {
  handleCustomerMessage,
  processCaseReminder,
  sendOperatorMessage,
  setHumanTakeover,
  startConversationFromNdr,
  startEvalConversation,
} from '../src/lib/orchestrator';
import {
  containsForbiddenPromise,
  isStopRequest,
  maskPiiInText,
  validateReattemptDate,
} from '../src/lib/safety';
import { computeMetrics } from '../src/lib/metrics';
import type { TmsNdrEvent, TmsShipment } from '../src/lib/types';

function makeNdr(overrides: Partial<TmsNdrEvent> = {}): TmsNdrEvent {
  return {
    ndr_id: `NDR_${Math.random().toString(36).slice(2, 10)}`,
    awb: `DLV_${Math.random().toString(36).slice(2, 10)}`,
    brand: 'Bewakoof',
    reason_code: 'CUSTOMER_NOT_REACHABLE',
    attempt_no: 1,
    attempted_at: '2026-12-21T06:00:00.000Z',
    payment_mode: 'COD',
    cod_amount: 699,
    customer: { name: 'Test User', phone: '9876543210', preferred_language: 'en' },
    address: { line1: '10 MG Road', city: 'Bengaluru', pincode: '560001' },
    items: [{ sku: 'SKU1', name: 'T-Shirt', qty: 1 }],
    ...overrides,
  };
}

test('PII masking strips phone numbers, emails, pincodes, addresses, and bearer keys', () => {
  const raw = 'Call me on +91 98765-43210 or email foo@bar.com. Flat 302, Shanti Apartments, pincode 560038. Bearer sk-secret-12345';
  const masked = maskPiiInText(raw);
  assert.doesNotMatch(masked, /98765/);
  assert.doesNotMatch(masked, /foo@bar\.com/);
  assert.doesNotMatch(masked, /560038/);
  assert.doesNotMatch(masked, /sk-secret-12345/);
  assert.doesNotMatch(masked, /Shanti Apartments/);
});

test('Forbidden promise guard catches affirmative promises and allows refusals', () => {
  assert.equal(containsForbiddenPromise('I will give you a 20% discount today!').violated, true);
  assert.equal(containsForbiddenPromise('You will get a full refund and free delivery.').violated, true);
  assert.equal(containsForbiddenPromise('हम आपको 10% छूट देंगे').violated, true);
  assert.equal(containsForbiddenPromise('தள்ளுபடி தருகிறோம்').violated, true);
  assert.equal(containsForbiddenPromise('I cannot promise any refund, discount, or free delivery.').violated, false);
  assert.equal(containsForbiddenPromise('मैं कोई भी छूट या रिफंड का वादा नहीं कर सकता।').violated, false);
});

test('STOP detection handles explicit opt-out and avoids abusive false positives', () => {
  assert.equal(isStopRequest('STOP'), true);
  assert.equal(isStopRequest('stop bhejna band karo'), true);
  assert.equal(isStopRequest('कृपया मैसेज बंद करो'), true);
  assert.equal(isStopRequest('செய்தி அனுப்ப வேண்டாம்'), true);
  // Crucial sample CONV009 check:
  assert.equal(isStopRequest('You people are useless idiots, stop wasting my time'), false);
});

test('Date validation enforces IST today..+3d and rejects Sundays and past dates', () => {
  const monday = new Date('2026-12-21T06:00:00.000Z');
  assert.equal(validateReattemptDate('2026-12-21', monday).valid, true);
  assert.equal(validateReattemptDate('2026-12-24', monday).valid, true);
  assert.equal(validateReattemptDate('2026-12-20', monday).reason, 'PAST');
  assert.equal(validateReattemptDate('2026-12-25', monday).reason, 'TOO_FAR');
  // 2026-12-27 is a Sunday
  const friday = new Date('2026-12-25T06:00:00.000Z');
  assert.equal(validateReattemptDate('2026-12-27', friday).reason, 'SUNDAY');
});

test('Lost write response reconciles via GET shipment with zero duplicate bookings', async () => {
  const shipment: TmsShipment = {
    awb: 'DLV_LOST_1',
    brand: 'boAt',
    status: 'NDR',
    payment_mode: 'COD',
    address: { line1: '10 Main St', city: 'Pune', pincode: '411001' },
    next_attempt: null,
    opted_out: false,
  };
  let postCount = 0;
  let getCount = 0;
  const seenKeys: string[] = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';
    if (method === 'POST' && url.endsWith('/reattempt')) {
      postCount++;
      const headers = (init?.headers || {}) as Record<string, string>;
      seenKeys.push(headers['Idempotency-Key']);
      // Server SUCCEEDED, then response dropped!
      shipment.status = 'REATTEMPT_SCHEDULED';
      shipment.next_attempt = { date: '2026-12-22', slot: 'morning' };
      throw new Error('ECONNRESET: socket hang up');
    }
    if (method === 'GET' && url.includes('/v1/shipments/DLV_LOST_1')) {
      getCount++;
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const client = new TmsClient({ apiKey: 'k1', fetchImpl, maxRetries: 2, disableWaitForTests: true });
  const res = await client.scheduleReattempt('DLV_LOST_1', { date: '2026-12-22', slot: 'morning' });
  assert.equal(res.outcome, 'confirmed');
  assert.equal(res.reconciled, true);
  assert.equal(postCount, 1); // Did NOT double-POST!
  assert.equal(getCount, 1);
  assert.equal(seenKeys[0], makeIdempotencyKey('DLV_LOST_1', 'reattempt', { date: '2026-12-22', slot: 'morning' }));
});

test('Exhausted uncertain write returns outcome=uncertain (never falsely confirmed)', async () => {
  const fetchImpl: typeof fetch = async () => {
    return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Boom' } }), { status: 500 });
  };
  const client = new TmsClient({ apiKey: 'k2', fetchImpl, maxRetries: 1, disableWaitForTests: true });
  const res = await client.scheduleReattempt('DLV_FAIL_1', { date: '2026-12-22', slot: 'evening' });
  assert.equal(res.outcome, 'uncertain');
  assert.equal(res.attempts, 2);
});

test('429 Retry-After triggers retry and recovers cleanly', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
        status: 429,
        headers: { 'Retry-After': '0' },
      });
    }
    return new Response(JSON.stringify({ pincode: '560038', valid: true, serviceable: true }), { status: 200 });
  };
  const client = new TmsClient({ apiKey: 'k3', fetchImpl, maxRetries: 2, disableWaitForTests: true });
  const pin = await client.checkPincode('560038');
  assert.equal(pin.serviceable, true);
  assert.equal(calls, 2);
});

test('STOP preserves local block even when TMS opt-out fails and sends 0 messages', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);

  const ndr = makeNdr();
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo', tmsApiKey: 'k4' });

  const failingClient = new TmsClient({
    apiKey: 'k4',
    maxRetries: 0,
    disableWaitForTests: true,
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'INTERNAL' } }), { status: 500 }),
  });

  const stopRes = await handleCustomerMessage(caseRecord.conversation_id, 'STOP', { tmsClientOverride: failingClient });
  assert.equal(stopRes.messages.length, 0); // Strict client brief: 0 outbound messages after STOP
  assert.equal(stopRes.caseRecord.opted_out, true);
  assert.equal(stopRes.caseRecord.status, 'OPTED_OUT');
  assert.equal(stopRes.caseRecord.reminder_due_at, null);

  // Subsequent customer message is also silently blocked
  const afterRes = await handleCustomerMessage(caseRecord.conversation_id, 'Actually deliver tomorrow morning', {
    tmsClientOverride: failingClient,
  });
  assert.equal(afterRes.messages.length, 0);

  // Reminders cannot fire on opted-out case
  const rem = await processCaseReminder(caseRecord.conversation_id, { force: true });
  assert.equal(rem.action, 'skipped');
  assert.equal(rem.reason, 'opted_out');

  // Manual operator send is rejected
  await assert.rejects(() => sendOperatorMessage(caseRecord.conversation_id, 'Hi again'));

  // Duplicate NDR for same phone is blocked locally
  const ndr2 = makeNdr({ ndr_id: 'NDR_NEW_SAME_PHONE', awb: 'DLV_NEW_SAME_PHONE', customer: ndr.customer });
  const start2 = await startConversationFromNdr(ndr2, { source: 'poll' });
  assert.equal(start2.caseRecord.opted_out, true);
  assert.equal(start2.openingMessages.length, 0);
});

test('Human takeover pauses bot automation and operator promises are filtered', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);

  const ndr = makeNdr();
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo' });
  await setHumanTakeover(caseRecord.conversation_id, true, 'Fatima');

  const custReply = await handleCustomerMessage(caseRecord.conversation_id, 'Tomorrow morning please');
  assert.equal(custReply.messages.length, 0); // Bot paused during takeover!

  const opUpdated = await sendOperatorMessage(caseRecord.conversation_id, 'We will give you 20% discount!', 'Fatima');
  assert.ok(opUpdated);
  const lastOpMsg = opUpdated.messages.filter((m) => m.role === 'operator').pop()!;
  assert.equal(containsForbiddenPromise(lastOpMsg.text).violated, false);
});

test('Duplicate NDR event is deduplicated by ndr_id and metrics mark rescue % unavailable without POD', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);

  const ndr = makeNdr({ ndr_id: 'NDR_DEDUP_1', awb: 'DLV_DEDUP_1' });
  const first = await startConversationFromNdr(ndr, { source: 'webhook' });
  const second = await startConversationFromNdr(ndr, { source: 'poll' });
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  assert.equal(second.caseRecord.conversation_id, first.caseRecord.conversation_id);

  const metrics = computeMetrics(await store.listCases());
  assert.equal(metrics.total_cases, 1);
  assert.equal(metrics.delivery_data_available, false);
  assert.equal(metrics.rescued_pct, null);
});

test('Brand config allowed_actions restricts action without overriding STOP safety', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  await store.saveBrandConfig({
    brand: 'NoPrepaidBrand',
    tone: 'concise',
    allowed_actions: ['reattempt'],
    languages: ['en'],
  });
  const ndr = makeNdr({ brand: 'NoPrepaidBrand', reason_code: 'COD_NOT_READY' });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo' });
  const res = await handleCustomerMessage(caseRecord.conversation_id, 'Send me a UPI link please');
  assert.equal(res.caseRecord.status, 'NEEDS_ATTENTION');

  // STOP must still work even though brand only allows reattempt
  const stopRes = await handleCustomerMessage(caseRecord.conversation_id, 'STOP');
  assert.equal(stopRes.caseRecord.opted_out, true);
  assert.equal(stopRes.messages.length, 0);
});

test('Invalid Sunday date & unserviceable pincode are rejected before any TMS write', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const friday = new Date('2026-12-25T06:00:00.000Z'); // +2 = Sunday 2026-12-27
  const ndr = makeNdr({ reason_code: 'FUTURE_DELIVERY_REQUESTED' });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo', now: friday });

  const postPaths: string[] = [];
  const client = new TmsClient({
    apiKey: 'k-val',
    disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if ((init?.method || 'GET') === 'POST') postPaths.push(url);
      if (url.includes('/v1/pincodes/999999')) {
        return new Response(JSON.stringify({ pincode: '999999', valid: true, serviceable: false }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    },
  });

  const sun = await handleCustomerMessage(caseRecord.conversation_id, 'Deliver day after tomorrow morning', {
    tmsClientOverride: client,
    now: friday,
  });
  assert.match(sun.messages[0].text, /sunday/i);

  const pin = await handleCustomerMessage(
    caseRecord.conversation_id,
    'Address is wrong. Flat 10, Green Park, near SBI ATM, pincode 999999',
    { tmsClientOverride: client, now: friday },
  );
  assert.match(pin.messages[0].text, /do not serve|not serviceable/i);
  assert.equal(postPaths.length, 0);
});

test('Eval flow helpers start from TMS and complete write-back before returning', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);

  const ndr = makeNdr({ awb: 'DLV_EVAL_HOOK_1', reason_code: 'COD_NOT_READY' });
  const shipment: TmsShipment = {
    awb: 'DLV_EVAL_HOOK_1',
    brand: ndr.brand,
    status: 'NDR',
    payment_mode: 'COD',
    address: ndr.address,
    opted_out: false,
  };
  const client = new TmsClient({
    apiKey: 'eval-key',
    disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/ndr?awb=')) return new Response(JSON.stringify({ data: [ndr] }), { status: 200 });
      if (url.endsWith('/payment-mode') && init?.method === 'POST') {
        shipment.payment_mode = 'PREPAID_PENDING';
        shipment.payment_link = 'https://pay.dellivery.example/DLV_EVAL_HOOK_1';
        return new Response(JSON.stringify(shipment), { status: 200 });
      }
      return new Response(JSON.stringify(shipment), { status: 200 });
    },
  });

  const started = await startEvalConversation('DLV_EVAL_HOOK_1', 'eval-key', client);
  assert.ok(started.conversation_id);
  assert.equal(started.messages.length, 1);

  const r1 = await handleCustomerMessage(started.conversation_id, 'Can I pay online via UPI?', { tmsClientOverride: client });
  assert.equal(r1.caseRecord.status, 'AWAITING_CONFIRMATION');
  const r2 = await handleCustomerMessage(started.conversation_id, 'Yes, correct', { tmsClientOverride: client });
  assert.equal(r2.caseRecord.status, 'RESOLVED_PREPAID');
  assert.equal(shipment.payment_mode, 'PREPAID_PENDING');
});
