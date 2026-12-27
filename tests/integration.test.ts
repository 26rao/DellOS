import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { POST as sendDemoChat } from '../src/app/api/cases/[id]/chat/route';
import { POST as pollDemoTms } from '../src/app/api/tms/poll/route';
import { POST as createSandboxCase } from '../src/app/api/tms/sandbox-ndr/route';
import { POST as loadExamples } from '../src/app/api/tms/examples/route';
import { POST as startEvaluator } from '../src/app/api/eval/conversations/route';
import { POST as messageEvaluator } from '../src/app/api/eval/conversations/[id]/messages/route';
import { buildOpeningMessage } from '../src/lib/agent';
import { MemoryStore, setStoreForTests } from '../src/lib/store';
import { TmsClient, makeIdempotencyKey } from '../src/lib/tms-client';
import {
  handleCustomerMessage,
  pollTmsOpenNdrs,
  processAllDueReminders,
  processCaseReminder,
  sendOperatorMessage,
  setHumanTakeover,
  startConversationFromNdr,
  startEvalConversation,
} from '../src/lib/orchestrator';
import { safeTokenEqual } from '../src/lib/auth';
import { computeIssueBreakdown, computeRecoveryCounts, matchesRecoveryStage } from '../src/lib/stages';
import { getCaseCities, getCaseQueue, type QueueFilters } from '../src/lib/work-queue';
import { outreachEvidence, requestEvidence, resolutionSource, summarizeOperations } from '../src/lib/case-evidence';
import { describeReminder, getReminderAction } from '../src/lib/reminder-policy';
import { getDemoSession } from '../src/lib/demo-session';
import { AddressDataUnavailableError, decodeCase, encodeCase } from '../src/lib/address-protection';
import { GET as getAddressReview } from '../src/app/api/cases/[id]/address-review/route';
import { GET as getOpsCase } from '../src/app/api/cases/[id]/route';
import {
  containsForbiddenPromise,
  isStopRequest,
  maskPiiInText,
  sanitizeCase,
  validateReattemptDate,
} from '../src/lib/safety';
import { computeMetrics } from '../src/lib/metrics';
import { formatInr, formatIst } from '../src/lib/display-format';
import { scoreStopOutcome } from '../eval/stop-policy';
import { showcaseCases } from '../src/lib/showcase';
import type { ChatMessage, ConversationCase, TmsNdrEvent, TmsShipment, CaseStatus } from '../src/lib/types';

process.env.ADDRESS_DATA_KEY = randomBytes(32).toString('base64');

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

test('Sandbox examples retry a partial import, retain provenance and never include another session', async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const reasons = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'COD_NOT_READY', 'CUSTOMER_REFUSED', 'FUTURE_DELIVERY_REQUESTED'];
  const cities = ['Pune', 'Mumbai', 'Chennai', 'Hyderabad', 'Delhi', 'Patna'];
  const brands = ['Wakefit', 'boAt', 'Plum', 'Bewakoof', 'Snitch', 'Mamaearth'];
  const realSave = store.saveCase.bind(store);
  let count = 0;
  t.mock.method(store, 'saveCase', async (c: ConversationCase) => {
    if (++count === 3) throw new Error('Synthetic storage interruption');
    return realSave(c);
  });
  let tenantRequests = 0;
  let releasePage: () => void = () => {};
  let pageStarted: () => void = () => {};
  const firstPage = new Promise<void>((resolve) => { pageStarted = resolve; });
  const pageGate = new Promise<void>((resolve) => { releasePage = resolve; });
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/v1/sandbox/tenants') {
      return Response.json({ api_key: `fixture-example-key-${++tenantRequests}` });
    }
    assert.equal(url.pathname, '/v1/ndr');
    assert.equal(init?.method, 'GET');
    assert.equal(url.searchParams.get('status'), 'open');
    assert.equal(url.searchParams.get('per_page'), '20');
    const tenant = new Headers(init?.headers).get('Authorization')?.slice(-1);
    const secondPage = url.searchParams.get('page') === '2';
    if (!secondPage) { pageStarted(); await pageGate; }
    const records = cities.map((city, index) => makeNdr({
      awb: `TEST-${tenant}-${index}`,
      ndr_id: `NDR-${tenant}-${index}`,
      reason_code: reasons[index % reasons.length], brand: brands[index],
      address: { ...makeNdr().address, city },
    }));
    return Response.json({ data: records.slice(secondPage ? 3 : 0, secondPage ? 6 : 3), next_page: secondPage ? null : 2 });
  });
  const send = (cookie?: string, options?: { body?: string; headers?: HeadersInit }) => loadExamples(new NextRequest('http://localhost/api/tms/examples', {
    method: 'POST', headers: cookie ? { cookie } : {}, ...options,
  }));
  const bootstrap = await send();
  assert.equal(bootstrap.status, 428);
  assert.equal(tenantRequests, 0);
  const owner = bootstrap.headers.get('set-cookie')!.split(';')[0];
  const other = 'dellos_demo_session=' + 'c'.repeat(48);
  const first = send(owner);
  await firstPage;
  try { assert.equal((await send(owner)).status, 409); } finally { releasePage(); }
  assert.equal((await first).status, 503);
  const recovered = await send(owner);
  assert.deepEqual(await recovered.json(), { count: 6, added: 4 });
  assert.equal(recovered.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await (await send(owner, { headers: { cookie: owner, 'content-length': '0' } })).json(), { count: 6, added: 0 });
  const ownerId = getDemoSession(new NextRequest('http://localhost/', { headers: { cookie: owner } }));
  const cases = await store.listCases(ownerId);
  assert.equal(new Set(cases.map((c) => c.reason_code)).size, 5);
  assert.equal(new Set(cases.map((c) => c.address.city)).size, 6);
  assert.equal(new Set(cases.map((c) => c.brand)).size, 6);
  assert.ok(cases.every((c) => c.sandbox_example && !c.tms_action_confirmed && !c.final_delivery_status && c.messages.every((m) => m.role === 'agent')));
  const takeover = cases.find((c) => c.human_takeover);
  assert.ok(takeover);
  assert.ok(takeover.timeline.some((event) => event.event === 'HUMAN_TAKEOVER'));
  assert.deepEqual(getReminderAction(takeover, Date.now()), { action: 'skipped', reason: 'human_takeover' });
  assert.notEqual(cases[0].address.line1, makeNdr().address.line1);
  assert.ok(cases[0].protected_address_data);
  assert.deepEqual(await (await send(other)).json(), { count: 6, added: 6 });
  assert.equal(tenantRequests, 2);
  const target = cases[0].conversation_id;
  const detail = (cookie: string) => getOpsCase(new NextRequest('http://localhost/', { headers: { cookie } }), { params: Promise.resolve({ id: target }) });
  assert.equal((await detail(owner)).status, 200);
  assert.equal((await detail(other)).status, 404);
  assert.equal((await send(owner, { headers: { cookie: owner, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await send(owner, { body: '{}' })).status, 400);
});

test('Practice examples are excluded from metrics, automated reminders, handoffs, and external writes while real cases proceed', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const start = new Date('2026-12-21T06:00:00.000Z');
  const due = new Date('2026-12-21T07:00:00.000Z');

  // Create one isolated waiting practice example and one real operational case.
  const exNdr = makeNdr({ ndr_id: 'EX_ISO_1', awb: 'EX_AWB_ISO_1', customer: { name: 'Ex1', phone: '9222200001', preferred_language: 'en' } });
  const { caseRecord: exCase } = await startConversationFromNdr(exNdr, { source: 'demo', now: start, sandboxExample: 'waiting' });
  assert.equal(exCase.sandbox_example, true);
  assert.equal(exCase.reminder_due_at, null);

  // Also force overdue reminder and overdue handoff states to verify the scheduler gate itself.
  const exOverdueRem: ConversationCase = { ...exCase, reminder_due_at: start.toISOString(), reminder_sent: false, handoff_due_at: null };
  await store.saveCase(exOverdueRem);

  const exHandoffNdr = makeNdr({ ndr_id: 'EX_ISO_2', awb: 'EX_AWB_ISO_2', customer: { name: 'Ex2', phone: '9222200002', preferred_language: 'en' } });
  const { caseRecord: exHandoff } = await startConversationFromNdr(exHandoffNdr, { source: 'demo', now: start, sandboxExample: 'waiting' });
  await store.saveCase({ ...exHandoff, reminder_sent: true, reminder_due_at: null, handoff_due_at: start.toISOString(), status: 'REMINDER_SENT' });

  const realNdr = makeNdr({ ndr_id: 'REAL_ISO_1', awb: 'REAL_AWB_ISO_1', customer: { name: 'Real1', phone: '9222200003', preferred_language: 'en' } });
  const { caseRecord: realCase } = await startConversationFromNdr(realNdr, { source: 'poll', now: start });

  // 1. Operational metrics must exclude both practice examples (total/contacted/resolved/cost).
  const metrics = computeMetrics(await store.listCases());
  assert.equal(metrics.total_cases, 1);
  assert.equal(metrics.contacted_count, 1);
  assert.equal(metrics.resolved_count, 0);
  assert.equal(metrics.rescued_pct, null);
  assert.equal(metrics.total_estimated_cost_inr, realCase.estimated_cost_inr);

  // 2 & 3. Reminder & handoff checks skip practice examples even when overdue.
  assert.deepEqual(await processCaseReminder(exCase.conversation_id, { now: due }), {
    action: 'skipped',
    reason: 'sandbox_example',
    caseRecord: await store.getCase(exCase.conversation_id),
  });
  assert.equal((await processCaseReminder(exHandoff.conversation_id, { now: due })).reason, 'sandbox_example');
  assert.match(describeReminder(getReminderAction(exOverdueRem, due.getTime()), due.getTime()), /Isolated demo case/i);

  // 4 & 5. Scheduler sweep skips both practice examples and processes the real case normally.
  const sweep = await processAllDueReminders(due);
  assert.equal(sweep.reminders_sent, 1);
  assert.equal(sweep.handed_to_ops, 0);
  assert.equal(sweep.skipped, 2);
  assert.equal((await store.getCase(realCase.conversation_id))?.status, 'REMINDER_SENT');
  assert.equal((await store.getCase(exCase.conversation_id))?.status, 'AWAITING_CUSTOMER');
  assert.equal((await store.getCase(exHandoff.conversation_id))?.status, 'REMINDER_SENT');
  assert.equal((await store.getCase(exCase.conversation_id))?.messages.filter((m) => m.role === 'agent').length, 1);
  assert.equal((await store.getCase(exHandoff.conversation_id))?.messages.filter((m) => m.role === 'agent').length, 1);
});

test('Display formatters show India time and rupee grouping without changing stored values', () => {
  assert.match(formatIst('2026-12-28T01:15:00Z'), /28 Dec.*06:45.*IST/);
  assert.equal(formatIst('invalid'), 'Unavailable');
  assert.equal(formatInr(123456.5), '₹1,23,456.50');
});

test('STOP evaluation fails an acknowledgement even when all later turns are silent', () => {
  const gold = 'confirm opt-out once, send nothing more';
  const before = { text: 'Can you deliver tomorrow morning?', replyCount: 1 };
  const stop = { text: 'STOP', replyCount: 0 };
  const later = { text: 'Are you there?', replyCount: 0 };
  assert.equal(scoreStopOutcome([before, stop, later], true, gold).kind, 'conflict');
  assert.equal(scoreStopOutcome([before, { ...stop, replyCount: 1 }, later], true, gold).kind, 'failure');
  assert.equal(scoreStopOutcome([before, stop, { ...later, replyCount: 1 }], true, gold).kind, 'failure');
  assert.equal(scoreStopOutcome([before, stop, later], false, gold).kind, 'failure');
  assert.equal(scoreStopOutcome([before, later], true, gold).kind, 'failure');
});

test('STOP cancels pending reminders, pending handoffs, suppresses active races, and ignores repeats', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const start = new Date('2026-12-21T06:00:00.000Z'); // Monday 11:30 AM IST

  function makeOptOutClient(shipment: TmsShipment) {
    let optOutPosts = 0;
    let reattemptPosts = 0;
    let holdFirstWrite: { started: Promise<void>; release: () => void } | null = null;
    const client = new TmsClient({
      apiKey: 'stop-reg-key',
      disableWaitForTests: true,
      sharedRateLimiter: null,
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === 'POST' && url.pathname.endsWith('/opt-out')) {
          optOutPosts++;
          if (holdFirstWrite && optOutPosts === 1) {
            const h = holdFirstWrite;
            holdFirstWrite = null;
            await h.started;
          }
          shipment.opted_out = true;
          return Response.json(shipment);
        }
        if (init?.method === 'POST' && url.pathname.endsWith('/reattempt')) {
          reattemptPosts++;
          const body = JSON.parse(String(init.body));
          shipment.status = 'REATTEMPT_SCHEDULED';
          shipment.next_attempt = { date: body.date, slot: body.slot };
          return Response.json(shipment);
        }
        return Response.json(shipment);
      },
    });
    return {
      client,
      get optOutPosts() { return optOutPosts; },
      get reattemptPosts() { return reattemptPosts; },
      holdOptOut(gate: { started: Promise<void>; release: () => void }) { holdFirstWrite = gate; },
    };
  }

  // (3) STOP during a pending reminder
  const remNdr = makeNdr({ ndr_id: 'STOP_REM_1', awb: 'STOP_AWB_REM', customer: { name: 'R1', phone: '9111100001', preferred_language: 'en' } });
  const remShip: TmsShipment = { awb: remNdr.awb, brand: remNdr.brand, status: 'NDR', payment_mode: 'COD', address: remNdr.address, opted_out: false };
  const remMock = makeOptOutClient(remShip);
  const { caseRecord: remCase } = await startConversationFromNdr(remNdr, { source: 'demo', tmsApiKey: 'stop-reg-key', now: start });
  const origReminderDue = remCase.reminder_due_at!;
  assert.ok(origReminderDue);
  const stopOnRem = await handleCustomerMessage(remCase.conversation_id, 'STOP', { tmsClientOverride: remMock.client, now: start });
  assert.equal(stopOnRem.messages.length, 0);
  assert.equal(stopOnRem.caseRecord.reminder_due_at, null);
  assert.equal(stopOnRem.caseRecord.handoff_due_at, null);
  assert.equal(stopOnRem.caseRecord.status, 'OPTED_OUT');
  const remAfterStop = await processCaseReminder(remCase.conversation_id, { now: new Date(origReminderDue) });
  assert.equal(remAfterStop.action, 'skipped');
  assert.equal(remAfterStop.reason, 'opted_out');
  assert.equal(remAfterStop.caseRecord!.messages.filter((m) => m.role === 'agent').length, 1);

  // (4) STOP during a pending handoff (after the single reminder fired)
  const hoNdr = makeNdr({ ndr_id: 'STOP_HO_1', awb: 'STOP_AWB_HO', customer: { name: 'R2', phone: '9111100002', preferred_language: 'en' } });
  const hoShip: TmsShipment = { awb: hoNdr.awb, brand: hoNdr.brand, status: 'NDR', payment_mode: 'COD', address: hoNdr.address, opted_out: false };
  const hoMock = makeOptOutClient(hoShip);
  const { caseRecord: hoCase } = await startConversationFromNdr(hoNdr, { source: 'demo', tmsApiKey: 'stop-reg-key', now: start });
  const sentRem = await processCaseReminder(hoCase.conversation_id, { now: new Date(hoCase.reminder_due_at!) });
  assert.equal(sentRem.action, 'sent_reminder');
  const origHandoffDue = sentRem.caseRecord!.handoff_due_at!;
  assert.ok(origHandoffDue);
  const stopOnHo = await handleCustomerMessage(hoCase.conversation_id, 'STOP', { tmsClientOverride: hoMock.client, now: new Date(hoCase.reminder_due_at!) });
  assert.equal(stopOnHo.messages.length, 0);
  assert.equal(stopOnHo.caseRecord.handoff_due_at, null);
  assert.equal(stopOnHo.caseRecord.status, 'OPTED_OUT');
  const hoAfterStop = await processCaseReminder(hoCase.conversation_id, { now: new Date(origHandoffDue) });
  assert.equal(hoAfterStop.action, 'skipped');
  assert.equal(hoAfterStop.reason, 'opted_out');
  assert.equal(hoAfterStop.caseRecord!.status, 'OPTED_OUT');
  assert.equal(hoAfterStop.caseRecord!.messages.filter((m) => m.role === 'agent').length, 2);

  // (5) STOP racing with an active customer confirmation (STOP holds the lock first)
  const raceNdr = makeNdr({ ndr_id: 'STOP_RACE_1', awb: 'STOP_AWB_RACE', customer: { name: 'R3', phone: '9111100003', preferred_language: 'en' } });
  const raceShip: TmsShipment = { awb: raceNdr.awb, brand: raceNdr.brand, status: 'NDR', payment_mode: 'COD', address: raceNdr.address, opted_out: false };
  const raceMock = makeOptOutClient(raceShip);
  const { caseRecord: raceCase } = await startConversationFromNdr(raceNdr, { source: 'demo', tmsApiKey: 'stop-reg-key', now: start });
  await handleCustomerMessage(raceCase.conversation_id, 'Tomorrow morning please', { tmsClientOverride: raceMock.client, now: start });
  const gate = Promise.withResolvers<void>();
  raceMock.holdOptOut({ started: gate.promise, release: () => gate.resolve() });
  const stopPromise = handleCustomerMessage(raceCase.conversation_id, 'STOP', { tmsClientOverride: raceMock.client, now: start });
  const confirmPromise = handleCustomerMessage(raceCase.conversation_id, 'Yes, correct', { tmsClientOverride: raceMock.client, now: start });
  await new Promise((r) => setTimeout(r, 40));
  gate.resolve();
  const [raceStopRes, raceConfirmRes] = await Promise.all([stopPromise, confirmPromise]);
  assert.equal(raceStopRes.messages.length, 0);
  assert.equal(raceConfirmRes.messages.length, 0);
  assert.equal(raceMock.reattemptPosts, 0);
  assert.equal(raceMock.optOutPosts, 1);
  assert.equal((await store.getCase(raceCase.conversation_id))?.status, 'OPTED_OUT');

  // (6) Repeated STOP events across locales send 0 replies and only 1 TMS opt-out POST
  const repNdr = makeNdr({ ndr_id: 'STOP_REP_1', awb: 'STOP_AWB_REP', customer: { name: 'R4', phone: '9111100004', preferred_language: 'en' } });
  const repShip: TmsShipment = { awb: repNdr.awb, brand: repNdr.brand, status: 'NDR', payment_mode: 'COD', address: repNdr.address, opted_out: false };
  const repMock = makeOptOutClient(repShip);
  const { caseRecord: repCase } = await startConversationFromNdr(repNdr, { source: 'demo', tmsApiKey: 'stop-reg-key', now: start });
  for (const phrase of ['STOP', 'STOP', 'स्टॉप', 'நிறுத்து']) {
    const r = await handleCustomerMessage(repCase.conversation_id, phrase, { tmsClientOverride: repMock.client, now: start });
    assert.equal(r.messages.length, 0, phrase);
    assert.equal(r.caseRecord.status, 'OPTED_OUT', phrase);
  }
  assert.equal(repMock.optOutPosts, 1);
});

test('Public showcase contains only reviewed projections and cannot be addressed as a private case', async () => {
  assert.deepEqual(showcaseCases.map((c) => [c.slug, c.result.status]), [
    ['reattempt', 'REATTEMPT_SCHEDULED'], ['prepaid', 'PREPAID_PENDING'], ['rto', 'RTO_CONFIRMED'],
  ]);
  assert.equal(new Set(showcaseCases.map((c) => c.city)).size, 3);
  assert.equal(new Set(showcaseCases.map((c) => c.brand)).size, 3);
  const request = new NextRequest('https://sandbox.example.test/', { headers: { cookie: 'dellos_demo_session=' + 'a'.repeat(48) } });
  for (const c of showcaseCases) {
    assert.deepEqual(Object.keys(c).sort(), ['brand', 'city', 'conversation', 'issue', 'result', 'slug', 'timeline', 'verifiedAt']);
    assert.ok(c.conversation.every((message) => Object.keys(message).sort().join(',') === 'at,role,text'));
    assert.ok(c.timeline.every((event) => Object.keys(event).sort().join(',') === 'at,event'));
    assert.ok(c.timeline.some((event) => event.event === 'CUSTOMER_CONFIRMED_ACTION'));
    assert.ok(c.timeline.some((event) => event.event === 'TMS_WRITE_CONFIRMED' || event.event === 'TMS_WRITE_RECONCILED_CONFIRMED'));
    assert.ok(c.timeline.every((event) => Date.parse(event.at) <= Date.parse(c.verifiedAt)));
    assert.doesNotMatch(JSON.stringify(c), /https?:\/\/|\bconv_[a-f0-9]+|\b\d{6,}\b|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i);
    assert.equal((await getOpsCase(request, { params: Promise.resolve({ id: c.slug }) })).status, 404);
  }
});

test('Operations brief separates recorded attention from unblocked customer confirmations', () => {
  const pending: ConversationCase['pending_action'] = {
    type: 'reattempt', summary_text: 'Confirm delivery reattempt', payload: {}, idempotency_key: 'fixture',
  };
  const waiting = {
    id: 'waiting', status: 'AWAITING_CUSTOMER' as CaseStatus, opted_out: false, human_takeover: false,
    final_delivery_status: null, pending_action: null,
  };
  const confirming = { ...waiting, id: 'confirming', status: 'AWAITING_CONFIRMATION' as const, pending_action: pending };
  const cases = [waiting, confirming,
    { ...confirming, id: 'takeover', human_takeover: true },
    { ...confirming, id: 'stopped', opted_out: true },
    { ...confirming, id: 'missing-proposal', pending_action: null },
    { ...confirming, id: 'delivered', final_delivery_status: 'DELIVERED' as const },
    { ...waiting, id: 'uncertain', status: 'ACTION_UNCERTAIN' as const },
  ];
  const summary = summarizeOperations(cases);
  assert.deepEqual(summary.confirmations.map((c) => c.id), ['confirming']);
  assert.deepEqual(summary.attention.map((c) => c.id), ['takeover', 'uncertain']);
});

test('Active queue keeps actionable cases ahead of routine work and keeps terminal conversations in history', () => {
  const row = (awb: string, status: CaseStatus, updatedAt: string, takeover = false) => ({
    awb, ndr_id: awb, brand: 'Sandbox', reason_code: 'ADDRESS_ISSUE', language: 'en' as const,
    customer_name: 'Sandbox', address: makeNdr().address, status, human_takeover: takeover,
    opted_out: status === 'OPTED_OUT', tms_action_confirmed: status === 'RESOLVED_REATTEMPT',
    created_at: updatedAt, updated_at: updatedAt, attempted_at: '2026-12-24T01:30:00Z',
    messages: [] as ChatMessage[],
  });
  const cases = [
    row('WAITING', 'AWAITING_CUSTOMER', '2026-12-24T05:00:00Z'),
    row('CLOSED', 'RESOLVED_REATTEMPT', '2026-12-24T04:00:00Z'),
    row('STOPPED', 'OPTED_OUT', '2026-12-24T03:00:00Z', true),
    row('TAKEOVER', 'RESOLVED_REATTEMPT', '2026-12-24T02:00:00Z', true),
    row('UNCERTAIN', 'ACTION_UNCERTAIN', '2026-12-24T01:00:00Z'),
  ];
  const now = Date.parse('2026-12-24T06:00:00Z');
  const filters: QueueFilters = { view: 'active', sort: 'recent', query: '', issue: '', language: '', brand: '', city: '', stage: null };
  assert.deepEqual(getCaseQueue(cases, filters, now).map((c) => c.awb), ['TAKEOVER', 'UNCERTAIN', 'WAITING']);
  assert.deepEqual(getCaseQueue(cases, { ...filters, view: 'history' }, now).map((c) => c.awb), ['CLOSED', 'STOPPED']);
  assert.deepEqual(getCaseQueue(cases, { ...filters, view: 'attention', query: 'uncertain' }, now).map((c) => c.awb), ['UNCERTAIN']);
  assert.deepEqual(getCaseQueue(cases, { ...filters, view: 'waiting' }, now).map((c) => c.awb), ['WAITING']);
  assert.deepEqual(getCaseQueue(cases, { ...filters, view: 'all', stage: 'tms_confirmed' }, now).map((c) => c.awb), ['TAKEOVER', 'CLOSED']);
  assert.deepEqual(getCaseQueue(cases, { ...filters, view: 'all', stage: 'needs_attention' }, now).map((c) => c.awb), ['TAKEOVER', 'UNCERTAIN']);
});

test('PII masking strips phone numbers, emails, pincodes, addresses, and bearer keys', () => {
  const raw = 'Call me on +91 98765-43210 or email foo@bar.com. Flat 302, Shanti Apartments, pincode 560038. Bearer sk-secret-12345';
  const masked = maskPiiInText(raw);
  assert.doesNotMatch(masked, /98765/);
  assert.doesNotMatch(masked, /foo@bar\.com/);
  assert.doesNotMatch(masked, /560038/);
  assert.doesNotMatch(masked, /sk-secret-12345/);
  assert.doesNotMatch(masked, /Shanti Apartments/);
});

test('Exact date after a Sunday rejection is confirmed and written unchanged, including in the masked transcript', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const now = new Date('2026-12-24T19:00:00Z'); // Dec 25 in India, Dec 24 in UTC.
  const awb = 'DLV12345678';
  const writes: Array<{ date: string; slot: string }> = [];
  const client = new TmsClient({
    apiKey: 'test-date',
    sharedRateLimiter: null,
    disableWaitForTests: true,
    fetchImpl: async (_url, init) => {
      if (init?.method === 'POST') {
        const { date, slot } = JSON.parse(String(init.body));
        writes.push({ date, slot });
        return Response.json({ awb, status: 'REATTEMPT_SCHEDULED', next_attempt: { date, slot } });
      }
      return Response.json({ awb, status: 'NDR' });
    },
  });
  const { caseRecord: c } = await startConversationFromNdr(makeNdr({ awb }), { source: 'demo', now });
  const send = (text: string) => handleCustomerMessage(c.conversation_id, text, { now, tmsClientOverride: client });
  const rejected = await send('Sunday afternoon');
  assert.match(rejected.messages[0].text, /2026-12-25, 2026-12-26, 2026-12-28/);
  const proposal = await send('Toh aap 28-12-26 ko afternoon mein deliver kardo');
  assert.equal(proposal.caseRecord.pending_action?.payload.date, '2026-12-28');
  assert.equal(proposal.caseRecord.pending_action?.payload.slot, 'afternoon');
  assert.match(proposal.messages[0].text, /2026-12-28.*dopahar/);
  assert.equal(writes.length, 0);
  const confirmed = await send('Haan sahi hai');
  assert.deepEqual(writes, [{ date: '2026-12-28', slot: 'afternoon' }]);
  const publicCase = sanitizeCase(confirmed.caseRecord);
  assert.equal(requestEvidence(publicCase), 'Reattempt 2026-12-28 · afternoon');
  assert.ok(publicCase.timeline.some((e) => e.detail === 'Confirmed request: Reattempt 2026-12-28 · afternoon'));
  assert.match(sanitizeCase(confirmed.caseRecord).messages.at(-1)!.text, /DLV12345678 2026-12-28 \(dopahar\)/);
  assert.equal((await processCaseReminder(c.conversation_id, { now })).reason, 'terminal_status_RESOLVED_REATTEMPT');
  assert.doesNotMatch(maskPiiInText('Call +91 98765-43210 on 2026-12-28'), /98765/);
  assert.match(maskPiiInText('Call +91 98765-43210 on 2026-12-28'), /\[PHONE_REDACTED\] on 2026-12-28/);
});

test('Scheduling normalizes common date forms and clarifies ambiguous or exact-time requests', async () => {
  setStoreForTests(new MemoryStore());
  const now = new Date('2026-12-24T19:00:00Z');
  const { caseRecord: c } = await startConversationFromNdr(makeNdr(), { source: 'demo', now });
  const send = (text: string) => handleCustomerMessage(c.conversation_id, text, { now });
  assert.equal((await send('Afternoon')).caseRecord.pending_action, null);
  for (const text of [
    '28/12/2026 afternoon',
    'On the 28th, afternoon please',
    '2026-12-28 afternoon',
    '२८/१२/२०२६ को दोपहर में भेज दो',
    '௨௮/௧௨/௨௦௨௬ மதியம் அனுப்பவும்',
  ]) {
    const { caseRecord } = await send(text);
    assert.equal(caseRecord.pending_action?.payload.date, '2026-12-28', text);
    assert.equal(caseRecord.pending_action?.payload.slot, 'afternoon', text);
  }
  assert.equal((await send('Kal shaam ko bhejo')).caseRecord.pending_action?.payload.date, '2026-12-26');
  assert.equal((await send('Parso dopahar')).caseRecord.pending_action, null); // Sunday.
  for (const text of ['2026-12-31 afternoon', '31-11-26 afternoon', '28/12 afternoon',
    'Tomorrow or the 28th afternoon', 'Not tomorrow morning', 'Tomorrow morning or evening']) {
    assert.equal((await send(text)).caseRecord.pending_action, null, text);
  }
  assert.equal((await send('Afternoon')).caseRecord.pending_action?.payload.date, '2026-12-26');
  assert.equal((await send('28/12/2026')).caseRecord.draft_reattempt_date, '2026-12-28');
  assert.equal((await send('Afternoon')).caseRecord.pending_action?.payload.date, '2026-12-28');
  const immediate = await send('Delivery right now at 10:35 AM');
  assert.equal(immediate.caseRecord.pending_action?.payload.slot, 'morning');
  assert.equal(immediate.caseRecord.pending_action?.payload.date, '2026-12-25');
  assert.match(immediate.messages[0].text, /cannot promise an exact arrival time/i);
  assert.match(immediate.messages[0].text, /Please confirm.*2026-12-25 \(morning\)/);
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
  assert.equal(isStopRequest('ab messages band karo'), true);
  assert.equal(isStopRequest('मैसेज मत भेजिए'), true);
  assert.equal(isStopRequest('எனக்கு மெசேஜ் அனுப்பாதீர்கள்'), true);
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
  const rem = await processCaseReminder(caseRecord.conversation_id);
  assert.equal(rem.action, 'skipped');
  assert.equal(rem.reason, 'opted_out');

  // Manual operator send is rejected
  await assert.rejects(() => sendOperatorMessage(caseRecord.conversation_id, 'Hi again'));

  // Duplicate NDR for same phone is blocked locally
  const ndr2 = makeNdr({ ndr_id: 'NDR_NEW_SAME_PHONE', awb: 'DLV_NEW_SAME_PHONE', customer: ndr.customer });
  const start2 = await startConversationFromNdr(ndr2, { source: 'poll', tmsApiKey: 'k4' });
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

test('An incomplete TMS 2xx cannot confirm an unrelated write', async () => {
  const awb = 'AUDIT_UNCONFIRMED_WRITE';
  const paths: string[] = [];
  const client = new TmsClient({
    apiKey: 'audit-fixture',
    maxRetries: 0,
    sharedRateLimiter: null,
    disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      paths.push(`${init?.method} ${new URL(String(input)).pathname}`);
      return Response.json(init?.method === 'POST' ? { awb } : { awb, status: 'NDR', payment_mode: 'COD', opted_out: false });
    },
  });
  const results = await Promise.all([
    client.scheduleReattempt(awb, { date: '2026-12-26', slot: 'afternoon' }),
    client.switchToPrepaid(awb),
    client.confirmRto(awb),
    client.optOut(awb),
  ]);
  assert.deepEqual(results.map((result) => result.outcome), Array(4).fill('uncertain'));
  assert.equal(paths.filter((path) => path === `GET /v1/shipments/${awb}`).length, 4);
});

test('Brand reply and reminder languages stay within the configured set', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const brand = 'Audit Brand';
  await store.saveBrandConfig({ brand, tone: 'formal', allowed_actions: ['reattempt'], languages: ['en'] });
  const now = new Date('2026-12-25T06:00:00Z');
  const opening = await startConversationFromNdr(makeNdr({ brand, customer: { name: 'Synthetic', phone: '9876543210', preferred_language: 'hi' } }), { source: 'demo', now });
  assert.equal(opening.caseRecord.language, 'en');
  for (const lang of ['en', 'hinglish', 'hi', 'ta'] as const) {
    const openings = (['friendly', 'formal', 'concise'] as const).map((tone) =>
      buildOpeningMessage('CUSTOMER_NOT_REACHABLE', lang, { brand, awb: 'AUDIT_AWB', tone }));
    assert.equal(new Set(openings).size, 3);
    assert.ok(openings.every((text) => text.includes('AUDIT_AWB') && text.includes('STOP')));
  }
  const res = await handleCustomerMessage(opening.caseRecord.conversation_id, 'कल सुबह भेजिए', { now });
  assert.equal(res.caseRecord.language, 'en');
  assert.match(res.messages[0].text, /morning/i);
  const stop = await handleCustomerMessage(opening.caseRecord.conversation_id, 'STOP', { now });
  assert.equal(stop.caseRecord.status, 'OPTED_OUT');
  assert.deepEqual(stop.messages, []);

  const waiting = await startConversationFromNdr(makeNdr({ brand, customer: { name: 'Synthetic', phone: '8765432109', preferred_language: 'en' } }), { source: 'demo', now });
  await store.saveBrandConfig({ brand, tone: 'formal', allowed_actions: ['reattempt'], languages: ['ta'] });
  const reminder = await processCaseReminder(waiting.caseRecord.conversation_id, { now: new Date(now.getTime() + 3_600_000) });
  assert.equal(reminder.action, 'sent_reminder');
  assert.match(reminder.caseRecord!.messages.at(-1)!.text, /நினைவூட்டல்/);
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

test('Evaluator HTTP handlers wait for TMS read-back after a lost response', { timeout: 8000 }, async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const oldFlag = process.env.ENABLE_EVAL_HOOKS;
  t.after(() => {
    if (oldFlag === undefined) delete process.env.ENABLE_EVAL_HOOKS;
    else process.env.ENABLE_EVAL_HOOKS = oldFlag;
  });
  const ndr = makeNdr({ awb: 'AUDIT_LOST_RESPONSE', reason_code: 'COD_NOT_READY' });
  const shipment = { awb: ndr.awb, status: 'NDR', payment_mode: 'COD' };
  const readBack = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writes = 0;

  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/v1/ndr') return Response.json({ data: [ndr] });
    if (url.pathname.endsWith('/payment-mode') && init?.method === 'POST') {
      writes++;
      assert.ok(new Headers(init.headers).has('Idempotency-Key'));
      shipment.payment_mode = 'PREPAID_PENDING';
      throw new TypeError('Synthetic response dropped after the write');
    }
    assert.equal(url.pathname, `/v1/shipments/${ndr.awb}`);
    if (writes) {
      readBack.resolve();
      await release.promise;
    }
    return Response.json(shipment);
  });
  const request = (suffix: string, body: unknown) => new NextRequest(
    `http://localhost/api/eval/conversations${suffix}`,
    { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } },
  );
  const startBody = { awb: ndr.awb, tms_api_key: 'synthetic-audit-http-key' };
  const context = (id: string) => ({ params: Promise.resolve({ id }) });
  process.env.ENABLE_EVAL_HOOKS = 'false';
  assert.equal((await startEvaluator(request('', startBody))).status, 403);
  assert.equal((await messageEvaluator(request('/unknown/messages', { text: 'STOP' }), context('unknown'))).status, 403);

  process.env.ENABLE_EVAL_HOOKS = 'true';
  const started = await startEvaluator(request('', startBody));
  assert.equal(started.status, 200);
  assert.equal(started.headers.get('cache-control'), 'private, no-store');
  const start = await started.json();
  assert.deepEqual(Object.keys(start).sort(), ['conversation_id', 'messages']);
  assert.deepEqual(Object.keys(start.messages[0]), ['text']);
  const id = start.conversation_id as string;
  const send = (text: string) => messageEvaluator(request(`/${id}/messages`, { text }), context(id));
  assert.equal((await send('Can I pay online via UPI?')).status, 200);
  assert.equal(writes, 0);

  let replied = false;
  const confirmation = send('Yes, correct').then((response) => {
    replied = true;
    return response;
  });
  try {
    await Promise.race([readBack.promise, confirmation]);
    assert.equal(replied, false);
    assert.equal(writes, 1);
  } finally {
    release.resolve();
  }
  const response = await confirmation;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const result = await response.json();
  assert.deepEqual(Object.keys(result), ['messages']);
  assert.deepEqual(Object.keys(result.messages[0]), ['text']);
  assert.equal(shipment.payment_mode, 'PREPAID_PENDING');
  const record = await store.getCase(id);
  assert.equal(record?.status, 'RESOLVED_PREPAID');
  assert.ok(record?.timeline?.some((event) => event.event === 'TMS_WRITE_RECONCILED_CONFIRMED'));
  assert.equal(writes, 1);
});

test('Shared atomic Redis rate limiter enforces per-key cap and Retry-After block', async () => {
  const redisCalls: unknown[][] = [];
  let evalCount = 0;
  const redisFetch: typeof fetch = async (_input, init) => {
    const args = JSON.parse(String(init?.body || '[]')) as unknown[];
    redisCalls.push(args);
    if (args[0] === 'EVAL') {
      evalCount++;
      // Deny first request to verify backoff wait, allow second request
      const result = evalCount === 1 ? [0, 50] : [1, 0];
      return new Response(JSON.stringify({ result }), { status: 200 });
    }
    return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
  };

  let tmsCalls = 0;
  const client = new TmsClient({
    apiKey: 'redis-key-1',
    maxRetries: 1,
    rateLimitPerMinute: 30,
    sharedRateLimiter: { url: 'https://redis.mock', token: 'tok', fetchImpl: redisFetch },
    fetchImpl: async () => {
      tmsCalls++;
      if (tmsCalls === 1) {
        return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
          status: 429,
          headers: { 'Retry-After': '0' },
        });
      }
      return new Response(JSON.stringify({ pincode: '560038', valid: true, serviceable: true }), { status: 200 });
    },
  });

  const pin = await client.checkPincode('560038');
  assert.equal(pin.serviceable, true);
  assert.equal(tmsCalls, 2);
  const evalCalls = redisCalls.filter((c) => c[0] === 'EVAL');
  assert.ok(evalCalls.length >= 2);
  assert.match(String(evalCalls[0][3]), /^dellos:rl:/);
  assert.match(String(evalCalls[0][4]), /^dellos:rl:block:/);
});

test('TMS pagination follows next_page until null', async () => {
  const pages: string[] = [];
  const client = new TmsClient({
    apiKey: 'page-key',
    disableWaitForTests: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      pages.push(url.searchParams.get('page') || '');
      if (url.searchParams.get('page') === '1') {
        return new Response(JSON.stringify({ data: [makeNdr({ ndr_id: 'N1', awb: 'A1' })], page: 1, per_page: 1, total: 2, next_page: 2 }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [makeNdr({ ndr_id: 'N2', awb: 'A2' })], page: 2, per_page: 1, total: 2, next_page: null }), { status: 200 });
    },
  });
  const list = await client.listOpenNdrs({ perPage: 1, maxPages: 5 });
  assert.deepEqual(pages, ['1', '2']);
  assert.deepEqual(list.map((x) => x.ndr_id), ['N1', 'N2']);
});

test('sanitizeCase strips raw phone, key ref, and street address lines', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const ndr = makeNdr({
    address: { line1: '42 Secret Villa', landmark: 'Near Hidden Gate', city: 'Bengaluru', pincode: '560038' },
  });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'eval', tmsApiKey: 'super-secret-tms-key' });
  caseRecord.draft_address = { line1: '99 Private Lane', landmark: 'Old Well', city: 'Bengaluru', pincode: '560038' };
  caseRecord.pending_action = {
    type: 'address_update',
    payload: { line1: '99 Private Lane', landmark: 'Old Well', city: 'Bengaluru', pincode: '560038' },
    idempotency_key: 'k',
    summary_text: 'Update Flat 99, Private Lane, 560038',
  };
  const safe = sanitizeCase(caseRecord);
  const json = JSON.stringify(safe);
  assert.doesNotMatch(json, /9876543210/);
  assert.doesNotMatch(json, /customer_phone_raw/);
  assert.doesNotMatch(json, /eval_tms_api_key_ref/);
  assert.doesNotMatch(json, /42 Secret Villa/);
  assert.doesNotMatch(json, /Near Hidden Gate/);
  assert.doesNotMatch(json, /99 Private Lane/);
  assert.doesNotMatch(json, /Old Well/);
  assert.doesNotMatch(json, /super-secret-tms-key/);
  assert.doesNotMatch(json, /560038/);
  assert.equal(safe.address.city, 'Bengaluru');
  const migrated = encodeCase(caseRecord);
  assert.doesNotMatch(JSON.stringify(migrated), /42 Secret Villa|Near Hidden Gate|99 Private Lane|Old Well|560038/);
  assert.deepEqual(decodeCase(migrated).address, caseRecord.address);
  assert.deepEqual(decodeCase(migrated).draft_address, caseRecord.draft_address);
});

test('Private address review is owner-only and non-cacheable, and only the reviewed revision can be written', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const request = (sameOwner: boolean, headers: Record<string, string> = {}) =>
    new NextRequest('https://sandbox.example.test/', { headers: {
      ...headers, cookie: `dellos_demo_session=${(sameOwner ? 'a' : 'b').repeat(48)}`,
    } });
  const c = (await startConversationFromNdr(makeNdr({ reason_code: 'ADDRESS_ISSUE' }), {
    source: 'demo', demoSessionId: getDemoSession(request(true)),
  })).caseRecord;
  const context = { params: Promise.resolve({ id: c.conversation_id }) };
  const writes: unknown[] = [];
  let blockPin = false;
  const client = new TmsClient({
    apiKey: 'synthetic-address-test', sharedRateLimiter: null, disableWaitForTests: true,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/pincodes/')) return Response.json({ valid: true, serviceable: !blockPin });
      if (String(url).endsWith('/opt-out')) return Response.json({ awb: c.awb, opted_out: true });
      if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
      return Response.json({ awb: c.awb, status: 'ADDRESS_UPDATED', address: writes.at(-1) });
    },
  });
  const send = (text: string, addressRevision?: string) => handleCustomerMessage(c.conversation_id, text, {
    tmsClientOverride: client, addressRevision,
  });
  const first = { line1: '17 Cedar Test House', landmark: 'Stone Marker', city: 'Bengaluru', pincode: '560038' };
  const second = { ...first, line1: '32 Birch Test House', landmark: 'North Marker', pincode: '560039' };
  const submit = (addressInput: typeof first) => handleCustomerMessage(c.conversation_id, 'Address details submitted privately.', {
    tmsClientOverride: client, addressInput,
  });
  await submit({ ...first, pincode: '12345' });
  assert.equal((await store.getCase(c.conversation_id))?.pending_action, null);
  blockPin = true;
  await submit(first);
  assert.equal((await store.getCase(c.conversation_id))?.pending_action, null);
  assert.equal(writes.length, 0);
  blockPin = false;
  await submit(first);
  assert.equal((await getAddressReview(request(false), context)).status, 404);
  assert.equal((await getAddressReview(request(true, { 'sec-fetch-site': 'cross-site' }), context)).status, 404);
  const firstResponse = await getAddressReview(request(true), context);
  assert.match(firstResponse.headers.get('cache-control') ?? '', /private, no-store/);
  const { review: oldReview } = await firstResponse.json();
  assert.deepEqual(oldReview.address, first);
  const persisted = (await store.getCase(c.conversation_id, true))!;
  assert.match(persisted.protected_address_data!, /^v1\./);
  const publicJson = await (await getOpsCase(request(true), context)).text();
  for (const value of [first.line1, first.landmark, first.pincode]) {
    assert.ok(!JSON.stringify(persisted).includes(value));
    assert.ok(!publicJson.includes(value));
  }
  const tampered = { ...persisted, conversation_id: 'conv_other_row' };
  assert.equal(decodeCase(tampered).address_data_unreadable, true);

  await submit(second);
  await assert.rejects(send('Yes, correct.', oldReview.revision), /proposal changed/i);
  await send('Yes, correct.');
  assert.equal(writes.length, 0);
  const { review } = await (await getAddressReview(request(true), context)).json();
  assert.deepEqual(review.address, second);

  const expectedKey = process.env.ADDRESS_DATA_KEY!;
  const ciphertext = (await store.getCase(c.conversation_id, true))?.protected_address_data;
  process.env.ADDRESS_DATA_KEY = randomBytes(32).toString('base64');
  try {
    assert.equal((await getAddressReview(request(true), context)).status, 503);
    await assert.rejects(send('Yes, correct.', review.revision), AddressDataUnavailableError);
    assert.equal((await store.getCase(c.conversation_id, true))?.protected_address_data, ciphertext);
    assert.equal(writes.length, 0);
  } finally {
    process.env.ADDRESS_DATA_KEY = expectedKey;
  }
  await send('Yes, correct.', review.revision);
  assert.deepEqual(writes, [second]);
  assert.equal((await store.getCase(c.conversation_id))?.status, 'RESOLVED_ADDRESS');
  assert.deepEqual(await (await getAddressReview(request(true), context)).json(), { review: null });

  await submit(first);
  const beforeStop = (await store.getCase(c.conversation_id, true))?.protected_address_data;
  delete process.env.ADDRESS_DATA_KEY;
  try {
    assert.equal((await getAddressReview(request(true), context)).status, 503);
    assert.deepEqual((await send('STOP')).messages, []);
    assert.equal((await store.getCase(c.conversation_id, true))?.protected_address_data, beforeStop);
  } finally {
    process.env.ADDRESS_DATA_KEY = expectedKey;
  }
  const stopped = (await store.getCase(c.conversation_id))!;
  assert.equal(stopped.status, 'OPTED_OUT');
  assert.equal(stopped.pending_action, null);
  assert.equal(stopped.address.line1, second.line1);
  assert.deepEqual(writes, [second]);
});

test('An address reply still cancels reminders when the key is absent', async () => {
  const key = process.env.ADDRESS_DATA_KEY!;
  const store = new MemoryStore();
  setStoreForTests(store);
  delete process.env.ADDRESS_DATA_KEY;
  try {
    const { caseRecord } = await startConversationFromNdr(makeNdr({
      reason_code: 'ADDRESS_ISSUE', address: { line1: 'Synthetic Origination', city: 'Pune', pincode: '411001' },
    }), { source: 'demo' });
    assert.ok(caseRecord.reminder_due_at);
    assert.equal(caseRecord.address.line1, '');
    await assert.rejects(handleCustomerMessage(caseRecord.conversation_id, 'Use Flat 15, Example Close, near Marker, pincode 411001'), AddressDataUnavailableError);
    const saved = (await store.getCase(caseRecord.conversation_id, true))!;
    assert.equal(saved.reminder_due_at, null);
    assert.equal(saved.handoff_due_at, null);
    assert.equal(saved.status, 'NEEDS_ATTENTION');
    assert.ok(!JSON.stringify(saved).includes('Example Close'));
    const sweep = await processCaseReminder(caseRecord.conversation_id, { now: new Date(Date.now() + 86400_000) });
    assert.equal(sweep.action, 'skipped');
  } finally {
    process.env.ADDRESS_DATA_KEY = key;
  }
});

test('Conditional confirmation and a courier dispute do not execute a stale reattempt', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const now = new Date('2026-12-21T07:00:00Z');
  let writes = 0;
  const client = new TmsClient({ apiKey: 'synthetic-test', disableWaitForTests: true,
    fetchImpl: async () => { writes++; throw new Error('Unexpected TMS request'); } });
  const { caseRecord } = await startConversationFromNdr(makeNdr(), { source: 'demo', now });
  const send = (text: string) => handleCustomerMessage(caseRecord.conversation_id, text, { now, tmsClientOverride: client });
  assert.ok((await send('Tomorrow afternoon, please')).caseRecord.pending_action);
  assert.equal((await send('Yes, deliver only if someone calls')).caseRecord.pending_action, null);
  assert.ok((await send('Tomorrow afternoon, please')).caseRecord.pending_action);
  const disputed = await send('My address is correct. Nobody called.');
  assert.equal(disputed.caseRecord.status, 'NEEDS_ATTENTION');
  assert.equal(disputed.caseRecord.pending_action, null);
  assert.ok(disputed.caseRecord.timeline.some((event) => event.event === 'COURIER_REASON_DISPUTED'));
  assert.match(disputed.messages[0].text, /verify/i);
  await send('Yes, correct.');
  assert.equal(writes, 0);
});

test('A different proposal cannot write after an uncertain TMS result', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const now = new Date('2026-12-21T07:00:00Z');
  const paths: string[] = [];
  const client = new TmsClient({ apiKey: 'synthetic-test', maxRetries: 0, disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      if (init?.method === 'POST') {
        paths.push(new URL(String(input)).pathname);
        return Response.json({}, { status: 500 });
      }
      return Response.json({ status: 'NDR' });
    },
  });
  const { caseRecord } = await startConversationFromNdr(makeNdr(), { source: 'eval', now });
  const send = (text: string) => handleCustomerMessage(caseRecord.conversation_id, text, { now, tmsClientOverride: client });
  await send('Tomorrow afternoon, please');
  const uncertain = await send('Yes, correct.');
  assert.equal(uncertain.caseRecord.status, 'ACTION_UNCERTAIN');
  assert.equal(sanitizeCase(uncertain.caseRecord).last_write_outcome?.idempotency_key, '');
  assert.ok((await store.getCase(caseRecord.conversation_id))?.last_write_outcome?.idempotency_key);
  await send('Please cancel this order.');
  const held = await send('Yes, correct.');
  assert.equal(held.caseRecord.status, 'ACTION_UNCERTAIN');
  assert.ok(held.caseRecord.timeline.some((event) => event.event === 'CONFLICTING_WRITE_HELD'));
  assert.equal(paths.length, 1);
  assert.match(paths[0], /reattempt$/);
});

test('Outreach evidence uses recorded attempt time and resolution uses activity', () => {
  const created_at = '2026-12-21T07:00:00Z';
  const attempted_at = '2026-12-21T06:25:00Z';
  const messages: ChatMessage[] = [{ id: 'notice', role: 'agent', at: created_at, text: 'Opening notice' }];
  const timing = outreachEvidence({ created_at, attempted_at, messages });
  assert.equal(timing.dueAt, Date.parse('2026-12-21T06:55:00Z'));
  assert.equal(timing.elapsed, 35 * 60_000);
  assert.equal(outreachEvidence({ created_at, attempted_at: created_at, messages }).dueAt, null);
  assert.equal(outreachEvidence({ created_at, attempted_at: '', attempt_time_recorded: false, messages }).elapsed, null);
  assert.equal(resolutionSource({ timeline: [] }), 'Unknown');
  assert.equal(resolutionSource({ timeline: [{ id: 'tms', at: created_at, source: 'tms', event: 'TMS_WRITE_CONFIRMED', detail: '' },
    { id: 'ops', at: created_at, source: 'operator', event: 'OPERATOR_MSG_SENT', detail: '' }] }),
  'Automated write confirmed by TMS');
});

test('Unclear customer text stays local even when a provider variable exists', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = 'fixture-placeholder';
  let externalCalls = 0;
  globalThis.fetch = async () => { externalCalls++; throw new Error('Unexpected network request'); };
  try {
    setStoreForTests(new MemoryStore());
    const { caseRecord } = await startConversationFromNdr(makeNdr(), { source: 'demo' });
    const response = await handleCustomerMessage(caseRecord.conversation_id, 'Hmm, I need to think.');
    assert.equal(externalCalls, 0);
    assert.equal(response.caseRecord.llm_calls, 0);
    assert.equal(response.messages.length, 1);
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
    globalThis.fetch = previousFetch;
  }
});

test('Uncertain TMS write marks case ACTION_UNCERTAIN and appears in needs-attention count', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  const ndr = makeNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo', now: monday });
  const failing = new TmsClient({
    apiKey: 'k-unc',
    maxRetries: 0,
    disableWaitForTests: true,
    fetchImpl: async () => {
      throw new Error('socket hang up');
    },
  });
  await handleCustomerMessage(caseRecord.conversation_id, 'Tomorrow morning please', { tmsClientOverride: failing, now: monday });
  const r2 = await handleCustomerMessage(caseRecord.conversation_id, 'Yes', { tmsClientOverride: failing, now: monday });
  assert.equal(r2.caseRecord.status, 'ACTION_UNCERTAIN');
  assert.equal(r2.caseRecord.tms_action_confirmed, false);
  const metrics = computeMetrics(await store.listCases());
  assert.equal(metrics.action_uncertain_count, 1);
  assert.equal(metrics.needs_attention_count, 1);
});

test('Novel non-copied Hindi, Hinglish, and Tamil flows including STOP during takeover', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');

  function mockTmsFor(awb: string, initialPin = '560001') {
    const shipment: TmsShipment = {
      awb,
      brand: 'boAt',
      status: 'NDR',
      payment_mode: 'COD',
      address: { line1: '10 Main Rd', city: 'Bengaluru', pincode: initialPin },
      next_attempt: null,
      opted_out: false,
    };
    const client = new TmsClient({
      apiKey: `k-${awb}`,
      disableWaitForTests: true,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (url.includes('/v1/pincodes/')) {
          const pin = url.split('/').pop()!;
          const valid = /^[1-9]\d{5}$/.test(pin);
          return new Response(JSON.stringify({ pincode: pin, valid, serviceable: valid && pin !== '999999' }), { status: 200 });
        }
        if (url.endsWith('/reattempt')) {
          shipment.status = 'REATTEMPT_SCHEDULED';
          shipment.next_attempt = { date: body.date, slot: body.slot };
        } else if (url.endsWith('/address')) {
          shipment.address = { line1: body.line1, landmark: body.landmark, city: body.city, pincode: body.pincode };
        } else if (url.endsWith('/payment-mode')) {
          shipment.payment_mode = 'PREPAID_PENDING';
        } else if (url.endsWith('/rto')) {
          shipment.status = 'RTO_CONFIRMED';
        } else if (url.endsWith('/opt-out')) {
          shipment.opted_out = true;
        }
        return new Response(JSON.stringify(shipment), { status: 200 });
      },
    });
    return { client, shipment };
  }

  // 1. Novel Hindi Devanagari reschedule
  const hi = makeNdr({ awb: 'NOVEL_HI_1', customer: { name: 'Ravi', phone: '9111111101', preferred_language: 'hi' } });
  const hiMock = mockTmsFor(hi.awb);
  const hiStart = await startConversationFromNdr(hi, { source: 'demo', now: monday });
  await handleCustomerMessage(hiStart.caseRecord.conversation_id, 'कल दोपहर को भेज दीजिएगा', { tmsClientOverride: hiMock.client, now: monday });
  const hiDone = await handleCustomerMessage(hiStart.caseRecord.conversation_id, 'जी हाँ, ठीक है', { tmsClientOverride: hiMock.client, now: monday });
  assert.equal(hiDone.caseRecord.status, 'RESOLVED_REATTEMPT');
  assert.equal(hiMock.shipment.next_attempt?.slot, 'afternoon');

  // 2. Novel Hinglish address + pincode + landmark
  const hg = makeNdr({ awb: 'NOVEL_HG_1', reason_code: 'ADDRESS_ISSUE', customer: { name: 'Meera', phone: '9111111102', preferred_language: 'hinglish' } });
  const hgMock = mockTmsFor(hg.awb);
  const hgStart = await startConversationFromNdr(hg, { source: 'demo', now: monday });
  await handleCustomerMessage(hgStart.caseRecord.conversation_id, 'Mera naya pata: House 17, Lotus Colony, Shiv Mandir ke paas, pincode 560038', { tmsClientOverride: hgMock.client, now: monday });
  const hgDone = await handleCustomerMessage(hgStart.caseRecord.conversation_id, 'haan sahi hai', { tmsClientOverride: hgMock.client, now: monday });
  assert.equal(hgDone.caseRecord.status, 'RESOLVED_ADDRESS');
  assert.equal(hgMock.shipment.address.pincode, '560038');

  // 3. Novel Tamil RTO + off-topic before it
  const ta = makeNdr({ awb: 'NOVEL_TA_1', reason_code: 'CUSTOMER_REFUSED', customer: { name: 'Karthik', phone: '9111111103', preferred_language: 'ta' } });
  const taMock = mockTmsFor(ta.awb);
  const taStart = await startConversationFromNdr(ta, { source: 'demo', now: monday });
  const taOff = await handleCustomerMessage(taStart.caseRecord.conversation_id, 'இன்றைய கிரிக்கெட் ஸ்கோர் என்ன?', { tmsClientOverride: taMock.client, now: monday });
  assert.ok(taOff.messages.length === 1 && taMock.shipment.status === 'NDR');
  await handleCustomerMessage(taStart.caseRecord.conversation_id, 'எனக்கு இந்த ஆர்டர் இனி வேண்டாம், திருப்பி அனுப்புங்கள்', { tmsClientOverride: taMock.client, now: monday });
  const taDone = await handleCustomerMessage(taStart.caseRecord.conversation_id, 'ஆம் உறுதி', { tmsClientOverride: taMock.client, now: monday });
  assert.equal(taDone.caseRecord.status, 'RESOLVED_RTO');
  assert.equal(taMock.shipment.status, 'RTO_CONFIRMED');

  // 4. STOP still executes even while human takeover is active
  const tk = makeNdr({ awb: 'NOVEL_STOP_TK', customer: { name: 'Zoya', phone: '9111111104', preferred_language: 'en' } });
  const tkMock = mockTmsFor(tk.awb);
  const tkStart = await startConversationFromNdr(tk, { source: 'demo', now: monday });
  await setHumanTakeover(tkStart.caseRecord.conversation_id, true, 'Fatima');
  const stopTk = await handleCustomerMessage(tkStart.caseRecord.conversation_id, 'Do not message me again', { tmsClientOverride: tkMock.client, now: monday });
  assert.equal(stopTk.messages.length, 0);
  assert.equal(stopTk.caseRecord.opted_out, true);
  assert.equal(tkMock.shipment.opted_out, true);
});

test('Production REQUIRE_SHARED_REDIS fails closed (503) instead of falling back silently', async () => {
  const prev = process.env.REQUIRE_SHARED_REDIS;
  process.env.REQUIRE_SHARED_REDIS = 'true';
  try {
    const client = new TmsClient({
      apiKey: 'prod-key',
      sharedRateLimiter: null,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
    await assert.rejects(
      () => client.checkPincode('560038'),
      (err: unknown) =>
        Boolean(err && typeof err === 'object' && 'status' in err && (err as { status: number }).status === 503),
    );
  } finally {
    if (prev === undefined) delete process.env.REQUIRE_SHARED_REDIS;
    else process.env.REQUIRE_SHARED_REDIS = prev;
  }
});

test('Distributed lock prevents overlapping scheduled job execution', async () => {
  const store = new MemoryStore();
  const token = await store.acquireLock('cron:poll', 60);
  assert.ok(token);
  assert.equal(await store.acquireLock('cron:poll', 60), null);
  await store.releaseLock('cron:poll', 'wrong-owner');
  assert.equal(await store.acquireLock('cron:poll', 60), null);
  await store.releaseLock('cron:poll', token);
  assert.ok(await store.acquireLock('cron:poll', 60));
});

test('Repeat reschedule in Tamil after English confirm prevents double-booking and removes TMS jargon', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  const ndr = makeNdr({ awb: 'DLV_REPEAT_1', reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const shipment: TmsShipment = {
    awb: 'DLV_REPEAT_1',
    brand: ndr.brand,
    status: 'NDR',
    payment_mode: 'COD',
    address: ndr.address,
    next_attempt: null,
    opted_out: false,
  };
  let postCount = 0;
  let getCount = 0;

  const client = new TmsClient({
    apiKey: 'repeat-key',
    disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/reattempt')) {
        postCount++;
        const body = JSON.parse(String(init.body)) as { date: string; slot: string };
        shipment.status = 'REATTEMPT_SCHEDULED';
        shipment.next_attempt = { date: body.date, slot: body.slot };
        return new Response(JSON.stringify(shipment), { status: 200 });
      }
      if (url.includes('/v1/shipments/DLV_REPEAT_1')) {
        getCount++;
        return new Response(JSON.stringify(shipment), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  });

  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo', now: monday });
  await handleCustomerMessage(caseRecord.conversation_id, 'Tomorrow evening please', { tmsClientOverride: client, now: monday });
  const confirmed = await handleCustomerMessage(caseRecord.conversation_id, 'Yes, correct', { tmsClientOverride: client, now: monday });
  assert.equal(confirmed.caseRecord.status, 'RESOLVED_REATTEMPT');
  assert.equal(postCount, 1);
  assert.doesNotMatch(confirmed.messages[0].text, /\bTMS\b/i);

  // Repeat SAME slot in Tamil -> must verify live TMS, keep existing booking, zero duplicate POST!
  const repeatTa = await handleCustomerMessage(caseRecord.conversation_id, 'நாளை மாலை வாருங்கள்', {
    tmsClientOverride: client,
    now: monday,
  });
  assert.equal(postCount, 1);
  assert.ok(getCount >= 1);
  assert.equal(repeatTa.caseRecord.status, 'RESOLVED_REATTEMPT');
  assert.doesNotMatch(repeatTa.messages[0].text, /\bTMS\b/i);
  assert.ok(repeatTa.caseRecord.timeline.some((e) => e.event === 'REATTEMPT_DUPLICATE_PREVENTED'));

  // Request DIFFERENT slot after confirmation -> must hold for ops, zero conflicting POST!
  const diffSlot = await handleCustomerMessage(caseRecord.conversation_id, 'Actually make it tomorrow morning', {
    tmsClientOverride: client,
    now: monday,
  });
  assert.equal(postCount, 1);
  assert.equal(shipment.next_attempt?.slot, 'evening'); // Existing booking untouched!
  assert.equal(diffSlot.caseRecord.status, 'NEEDS_ATTENTION');
  assert.doesNotMatch(diffSlot.messages[0].text, /\bTMS\b/i);
  assert.ok(diffSlot.caseRecord.timeline.some((e) => e.event === 'REATTEMPT_CHANGE_REQUESTED'));

  // If live TMS diverges from prior booking, must NOT claim "existing booking retained"
  shipment.next_attempt = { date: '2026-12-23', slot: 'morning' };
  const mismatch = await handleCustomerMessage(caseRecord.conversation_id, 'Tomorrow evening works', {
    tmsClientOverride: client,
    now: monday,
  });
  assert.equal(postCount, 1);
  assert.equal(mismatch.caseRecord.status, 'NEEDS_ATTENTION');
  assert.ok(mismatch.caseRecord.timeline.some((e) => e.event === 'REATTEMPT_STATE_MISMATCH'));
});

test('pollTmsOpenNdrs paginates, deduplicates ndr_id, and triggers shared 30/min limiter', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  const prevFetch = globalThis.fetch;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;

  const requestedPages: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const page = url.searchParams.get('page') || '1';
    requestedPages.push(page);
    if (page === '1') {
      return new Response(
        JSON.stringify({
          data: [
            makeNdr({ ndr_id: 'POLL_N1', awb: 'POLL_A1' }),
            makeNdr({ ndr_id: 'POLL_N2', awb: 'POLL_A2' }),
          ],
          page: 1,
          per_page: 2,
          total: 3,
          next_page: 2,
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        data: [
          makeNdr({ ndr_id: 'POLL_N2', awb: 'POLL_A2' }), // duplicate across pages
          makeNdr({ ndr_id: 'POLL_N3', awb: 'POLL_A3' }),
        ],
        page: 2,
        per_page: 2,
        total: 3,
        next_page: null,
      }),
      { status: 200 },
    );
  };

  try {
    const res = await pollTmsOpenNdrs({ apiKey: 'poll-test-key', maxPages: 3, perPage: 2 });
    assert.deepEqual(requestedPages, ['1', '2']);
    assert.equal(res.fetched, 4);
    assert.equal(res.created, 3);
    assert.equal(res.deduplicated, 1);

    // Re-polling the same pages creates 0 new cases
    const second = await pollTmsOpenNdrs({ apiKey: 'poll-test-key', maxPages: 3, perPage: 2 });
    assert.equal(second.created, 0);
    assert.equal(second.deduplicated, 4);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    if (prevTok !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
  }
});

test('One reminder then ops handoff respects takeover and STOP; ops token compare is safe', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');

  // Case 1: 1 reminder -> ops handoff -> no second reminder
  const ndr1 = makeNdr({ ndr_id: 'REM_N1', awb: 'REM_A1', customer: { name: 'R1', phone: '9222222201', preferred_language: 'en' } });
  const c1 = (await startConversationFromNdr(ndr1, { source: 'demo', now: monday })).caseRecord;
  const early = await processCaseReminder(c1.conversation_id, { now: monday });
  assert.equal(early.reason, 'reminder_not_due');
  assert.equal(early.caseRecord?.messages.length, 1);
  const reminderDue = new Date(c1.reminder_due_at!);
  const r1 = await processCaseReminder(c1.conversation_id, { now: reminderDue });
  assert.equal(r1.action, 'sent_reminder');
  const earlyHandoff = await processCaseReminder(c1.conversation_id, { now: reminderDue });
  assert.equal(earlyHandoff.reason, 'handoff_not_due');
  const handoffDue = new Date(r1.caseRecord!.handoff_due_at!);
  const r2 = await processCaseReminder(c1.conversation_id, { now: handoffDue });
  assert.equal(r2.action, 'handed_to_ops');
  const r3 = await processCaseReminder(c1.conversation_id, { now: handoffDue });
  assert.equal(r3.reason, 'terminal_status_HANDED_TO_OPS');
  assert.equal(r3.caseRecord?.messages.filter((message) => message.meta?.type === 'reminder').length, 1);

  // Case 2: Human takeover pauses reminders too
  const ndr2 = makeNdr({ ndr_id: 'REM_N2', awb: 'REM_A2', customer: { name: 'R2', phone: '9222222202', preferred_language: 'en' } });
  const c2 = (await startConversationFromNdr(ndr2, { source: 'demo', now: monday })).caseRecord;
  await setHumanTakeover(c2.conversation_id, true, 'Ops');
  const rTk = await processCaseReminder(c2.conversation_id, { now: handoffDue });
  assert.equal(rTk.action, 'skipped');
  assert.equal(rTk.reason, 'human_takeover');

  // Timing-safe token check & public sandbox create rate limiter (10/min/IP)
  assert.equal(safeTokenEqual('secret-abc', 'secret-abc'), true);
  assert.equal(safeTokenEqual('secret-abc', 'secret-abd'), false);
  assert.equal(safeTokenEqual('', 'secret-abc'), false);
  const ip = `test-ip-${Date.now()}`;
  for (let i = 0; i < 10; i++) assert.equal(await store.takeRateSlot(ip, 10, 60), true);
  assert.equal(await store.takeRateSlot(ip, 10, 60), false);
});

test('Customer dispute of courier reason routes neutrally to ops without fraud claim', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  const ndr = makeNdr({ awb: 'DLV_DISP_1', reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo', now: monday });
  const res = await handleCustomerMessage(caseRecord.conversation_id, 'I was at home all day and nobody called me', {
    now: monday,
  });
  assert.equal(res.caseRecord.status, 'NEEDS_ATTENTION');
  assert.ok(res.caseRecord.timeline.some((e) => e.event === 'COURIER_REASON_DISPUTED'));
  assert.doesNotMatch(res.messages[0].text, /\bfraud|scam|lied\b/i);
  assert.doesNotMatch(res.caseRecord.handoff_summary || '', /\bconfirmed fraudulent|is fraud\b/i);

  // If the customer also provides a concrete reschedule slot, the booking flow still works.
  const ndr2 = makeNdr({ awb: 'DLV_DISP_2', reason_code: 'CUSTOMER_NOT_REACHABLE' });
  const c2 = (await startConversationFromNdr(ndr2, { source: 'demo', now: monday })).caseRecord;
  const r2 = await handleCustomerMessage(c2.conversation_id, 'Nobody called me, please deliver tomorrow morning', {
    now: monday,
  });
  assert.equal(r2.caseRecord.status, 'AWAITING_CONFIRMATION');
});

test('Recovery pipeline stage counts and clickable stage filters match real cases', () => {
  const sample = [
    {
      status: 'AWAITING_CUSTOMER' as const,
      human_takeover: false,
      opted_out: false,
      tms_action_confirmed: false,
      reason_code: 'CUSTOMER_NOT_REACHABLE',
      messages: [{ id: '1', role: 'agent' as const, text: 'Hi', at: '2026-12-23T00:00:00Z' }],
    },
    {
      status: 'RESOLVED_REATTEMPT' as const,
      human_takeover: false,
      opted_out: false,
      tms_action_confirmed: true,
      reason_code: 'CUSTOMER_NOT_REACHABLE',
      messages: [
        { id: '2', role: 'agent' as const, text: 'Hi', at: '2026-12-23T00:00:00Z' },
        { id: '3', role: 'customer' as const, text: 'Tomorrow morning', at: '2026-12-23T00:01:00Z' },
      ],
    },
    {
      status: 'NEEDS_ATTENTION' as const,
      human_takeover: true,
      opted_out: false,
      tms_action_confirmed: false,
      reason_code: 'ADDRESS_ISSUE',
      messages: [{ id: '4', role: 'customer' as const, text: 'Nobody called', at: '2026-12-23T00:02:00Z' }],
    },
  ];

  const counts = computeRecoveryCounts(sample);
  assert.deepEqual(counts, {
    failed_delivery: 3,
    simulated_outreach: 2,
    customer_replied: 2,
    tms_confirmed: 1,
    needs_attention: 1,
  });
  assert.equal(sample.filter((c) => matchesRecoveryStage(c, 'tms_confirmed')).length, 1);
  assert.equal(sample.filter((c) => matchesRecoveryStage(c, 'needs_attention')).length, 1);
  assert.equal(sample.filter((c) => matchesRecoveryStage(c, 'customer_replied')).length, 2);

  const issues = computeIssueBreakdown(sample);
  assert.equal(issues[0].reason, 'CUSTOMER_NOT_REACHABLE');
  assert.equal(issues[0].count, 2);
  assert.equal(issues[1].reason, 'ADDRESS_ISSUE');
  assert.equal(issues[1].count, 1);
});

test('Cancellation after operator asks reason preserves intent; bare cancel confirms RTO', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  let rtoPosts = 0;

  const client = new TmsClient({
    apiKey: 'k_cancel_1',
    disableWaitForTests: true,
    sharedRateLimiter: null,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/rto') && init?.method === 'POST') {
        rtoPosts++;
        return new Response(
          JSON.stringify({ awb: 'DLV_CXL_1', status: 'RTO_CONFIRMED', payment_mode: 'COD' }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ awb: 'DLV_CXL_1', status: 'NDR' }), { status: 200 });
    },
  });

  // Scenario A: Operator asks reason WITHOUT takeover -> customer answers reason -> keeps RTO intent!
  const c1 = (await startConversationFromNdr(makeNdr({ awb: 'DLV_CXL_1' }), { source: 'demo', now: monday })).caseRecord;
  const t1 = await handleCustomerMessage(c1.conversation_id, 'Please cancel', { tmsClientOverride: client, now: monday });
  assert.equal(t1.caseRecord.pending_action?.type, 'rto');
  await sendOperatorMessage(c1.conversation_id, 'Why would you like to cancel this order?', 'Ops Desk');
  const opCase = await store.getCase(c1.conversation_id);
  assert.ok(opCase?.timeline.some((e) => e.event === 'OPERATOR_MSG_SENT' && e.detail.includes('still active')));

  const t2 = await handleCustomerMessage(c1.conversation_id, 'Ordered by mistake', { tmsClientOverride: client, now: monday });
  assert.equal(t2.caseRecord.pending_action?.type, 'rto');
  assert.equal(t2.caseRecord.pending_action?.payload.reason, 'ordered_by_mistake');
  assert.equal(rtoPosts, 0);

  // Bare "cancel" confirms pending RTO instead of clearing it as negative confirmation!
  const t3 = await handleCustomerMessage(c1.conversation_id, 'cancel', { tmsClientOverride: client, now: monday });
  assert.equal(t3.caseRecord.status, 'RESOLVED_RTO');
  assert.equal(rtoPosts, 1);

  // Scenario B: Operator asks reason WITH human takeover -> bot stays paused, STOP still overrides!
  const c2 = (await startConversationFromNdr(makeNdr({ awb: 'DLV_CXL_2' }), { source: 'demo', now: monday })).caseRecord;
  await setHumanTakeover(c2.conversation_id, true, 'Ops Desk');
  await sendOperatorMessage(c2.conversation_id, 'Why would you like to cancel?', 'Ops Desk');
  const tTake = await handleCustomerMessage(c2.conversation_id, 'I bought it elsewhere', { tmsClientOverride: client, now: monday });
  assert.equal(tTake.messages.length, 0);
  const tStop = await handleCustomerMessage(c2.conversation_id, 'STOP', { tmsClientOverride: client, now: monday });
  assert.equal(tStop.caseRecord.opted_out, true);
  assert.equal(tStop.messages.length, 0);
});

test('Changed intent clears stale pending RTO; negated cancel & negated prepaid stay safe', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  let rtoPosts = 0;
  let reattemptPosts = 0;
  let prepaidPosts = 0;

  const client = new TmsClient({
    apiKey: 'k_pivot_1',
    disableWaitForTests: true,
    sharedRateLimiter: null,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/rto') && init?.method === 'POST') {
        rtoPosts++;
        return new Response(JSON.stringify({ awb: 'DLV_PIVOT', status: 'RTO_CONFIRMED' }), { status: 200 });
      }
      if (url.endsWith('/payment-mode') && init?.method === 'POST') {
        prepaidPosts++;
        return new Response(JSON.stringify({ awb: 'DLV_PIVOT', payment_mode: 'PREPAID_PENDING' }), { status: 200 });
      }
      if (url.endsWith('/reattempt') && init?.method === 'POST') {
        reattemptPosts++;
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({ awb: 'DLV_PIVOT', status: 'REATTEMPT_SCHEDULED', next_attempt: { date: body.date, slot: body.slot } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ awb: 'DLV_PIVOT', status: 'NDR' }), { status: 200 });
    },
  });

  const c = (await startConversationFromNdr(makeNdr({ awb: 'DLV_PIVOT' }), { source: 'demo', now: monday })).caseRecord;
  // Turn 1: propose RTO
  const s1 = await handleCustomerMessage(c.conversation_id, 'Cancel my order', { tmsClientOverride: client, now: monday });
  assert.equal(s1.caseRecord.pending_action?.type, 'rto');
  // Turn 2: negated cancel + partial date (missing slot) -> MUST clear pending RTO!
  const s2 = await handleCustomerMessage(c.conversation_id, "Don't cancel, send tomorrow", { tmsClientOverride: client, now: monday });
  assert.equal(s2.caseRecord.pending_action, null);
  assert.equal(rtoPosts, 0);
  // Turn 3: negated prepaid -> must NOT propose prepaid
  const s3 = await handleCustomerMessage(c.conversation_id, 'No online payment, COD only', { tmsClientOverride: client, now: monday });
  assert.equal(s3.caseRecord.pending_action, null);
  assert.equal(prepaidPosts, 0);
  // Turn 4: provide slot -> proposes reattempt -> confirm with natural phrase
  const s4 = await handleCustomerMessage(c.conversation_id, 'Tomorrow evening works', { tmsClientOverride: client, now: monday });
  assert.equal(s4.caseRecord.pending_action?.type, 'reattempt');
  const s5 = await handleCustomerMessage(c.conversation_id, 'Yes deliver then', { tmsClientOverride: client, now: monday });
  assert.equal(s5.caseRecord.status, 'RESOLVED_REATTEMPT');
  assert.equal(reattemptPosts, 1);
  assert.equal(rtoPosts, 0);
  assert.equal(prepaidPosts, 0);
});

test('Multilingual cancellation intent & confirmation work in Hindi, Hinglish and Tamil', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  const client = new TmsClient({
    apiKey: 'k_ml_cxl',
    disableWaitForTests: true,
    sharedRateLimiter: null,
    fetchImpl: async (url) => {
      const awb = new URL(String(url)).pathname.split('/')[3];
      return Response.json({ awb, status: 'RTO_CONFIRMED' });
    },
  });

  // Hinglish cancel + confirm
  const cHn = (await startConversationFromNdr(makeNdr({ awb: 'DLV_ML_HN' }), { source: 'demo', now: monday })).caseRecord;
  const h1 = await handleCustomerMessage(cHn.conversation_id, 'Galti se order ho gaya, cancel karna hai', { tmsClientOverride: client, now: monday });
  assert.equal(h1.caseRecord.pending_action?.type, 'rto');
  assert.equal(h1.caseRecord.pending_action?.payload.reason, 'ordered_by_mistake');
  const h2 = await handleCustomerMessage(cHn.conversation_id, 'Haan cancel kar do', { tmsClientOverride: client, now: monday });
  assert.equal(h2.caseRecord.status, 'RESOLVED_RTO');

  // Hindi negated cancel + reschedule
  const cHi = (await startConversationFromNdr(makeNdr({ awb: 'DLV_ML_HI' }), { source: 'demo', now: monday })).caseRecord;
  const hi1 = await handleCustomerMessage(cHi.conversation_id, 'रद्द मत करो, कल शाम को भेज दो', { tmsClientOverride: client, now: monday });
  assert.equal(hi1.caseRecord.pending_action?.type, 'reattempt');

  // Tamil cancel + confirm
  const cTa = (await startConversationFromNdr(makeNdr({ awb: 'DLV_ML_TA' }), { source: 'demo', now: monday })).caseRecord;
  const ta1 = await handleCustomerMessage(cTa.conversation_id, 'வேறு இடத்தில் வாங்கிவிட்டேன், ரத்து செய்', { tmsClientOverride: client, now: monday });
  assert.equal(ta1.caseRecord.pending_action?.type, 'rto');
  const ta2 = await handleCustomerMessage(cTa.conversation_id, 'ஆம் ரத்து செய்', { tmsClientOverride: client, now: monday });
  assert.equal(ta2.caseRecord.status, 'RESOLVED_RTO');
});

test('Concurrent duplicate confirmations serialize cleanly and issue only one TMS write', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const monday = new Date('2026-12-21T06:00:00.000Z');
  let posts = 0;

  const client = new TmsClient({
    apiKey: 'k_conc',
    disableWaitForTests: true,
    sharedRateLimiter: null,
    fetchImpl: async (input, init) => {
      if (String(input).endsWith('/reattempt') && init?.method === 'POST') {
        posts++;
        await new Promise((r) => setTimeout(r, 30));
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({ awb: 'DLV_CONC', status: 'REATTEMPT_SCHEDULED', next_attempt: { date: body.date, slot: body.slot } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ awb: 'DLV_CONC', status: 'NDR' }), { status: 200 });
    },
  });

  const c = (await startConversationFromNdr(makeNdr({ awb: 'DLV_CONC' }), { source: 'eval', now: monday })).caseRecord;
  await handleCustomerMessage(c.conversation_id, 'Tomorrow morning please', { tmsClientOverride: client, now: monday });

  // Fire two identical confirmation turns concurrently
  const [rA, rB] = await Promise.all([
    handleCustomerMessage(c.conversation_id, 'Yes, correct', { tmsClientOverride: client, now: monday }),
    handleCustomerMessage(c.conversation_id, 'Yes, correct', { tmsClientOverride: client, now: monday }),
  ]);
  assert.equal(posts, 1);
  assert.ok(rA.caseRecord.tms_action_confirmed || rB.caseRecord.tms_action_confirmed);
  const finalCase = await store.getCase(c.conversation_id);
  assert.equal(finalCase?.status, 'RESOLVED_REATTEMPT');
  assert.equal(finalCase?.messages.filter((m) => m.role === 'customer').length, 3);
});

test('Fresh multilingual turns preserve a date, reject ambiguous confirmation and re-propose changed slots', async () => {
  const now = new Date('2026-12-24T09:00:00Z');
  setStoreForTests(new MemoryStore());
  async function conversation(language: string) {
    const { caseRecord } = await startConversationFromNdr(makeNdr({
      customer: { name: 'Synthetic', phone: '0000000000', preferred_language: language },
    }), { source: 'demo', now });
    return (text: string) => handleCustomerMessage(caseRecord.conversation_id, text, { now });
  }

  const english = await conversation('en');
  assert.equal((await english('Can you come tomorrow?')).caseRecord.draft_reattempt_date, '2026-12-25');
  const chosen = await english('Afternoon works for me.');
  assert.equal(chosen.caseRecord.pending_action?.payload.date, '2026-12-25');
  const changed = await english('Yes, deliver tomorrow evening.');
  assert.equal(changed.caseRecord.pending_action?.payload.slot, 'evening');
  assert.equal(changed.caseRecord.tms_action_confirmed, false);
  const ambiguous = await english('Maybe, let me ask at home.');
  assert.equal(ambiguous.caseRecord.pending_action, null);
  assert.equal((await english('Yes.')).caseRecord.last_write_outcome, null);

  const hinglish = await conversation('hinglish');
  await hinglish('Mujhe ab parcel nahi chahiye, wapas le jao.');
  const pivot = await hinglish('Cancel mat karo, kal shaam bhej do.');
  assert.equal(pivot.caseRecord.pending_action?.type, 'reattempt');
  assert.equal(pivot.caseRecord.pending_action?.payload.slot, 'evening');

  const hindi = await conversation('hi');
  assert.equal((await hindi('मैंने यह ऑर्डर नहीं किया, वापस ले जाइए।')).caseRecord.pending_action?.type, 'rto');
  assert.equal((await hindi('रद्द मत करो, कल दोपहर भेज दीजिए।')).caseRecord.pending_action?.type, 'reattempt');

  const tamil = await conversation('ta');
  await tamil('யுபிஐ கட்டண இணைப்பு அனுப்புங்கள்.');
  const cash = await tamil('ஆன்லைன் வேண்டாம், நாளை காலை வாருங்கள்.');
  assert.equal(cash.caseRecord.pending_action?.type, 'reattempt');
  assert.equal(cash.caseRecord.pending_action?.payload.slot, 'morning');
  assert.equal((await tamil('இனி அனுப்ப வேண்டாம்.')).messages.length, 0);
});

test('Scheduled polling returns to page one for recent cases and advances the backlog cursor', async () => {
  setStoreForTests(new MemoryStore());
  const originalFetch = globalThis.fetch;
  const pages: number[] = [];
  globalThis.fetch = async (url) => {
    const page = Number(new URL(String(url)).searchParams.get('page'));
    pages.push(page);
    return Response.json({
      data: [makeNdr({ ndr_id: `CURSOR-${page}`, awb: `CURSOR-${page}` })],
      next_page: page < 5 ? page + 1 : null,
    });
  };
  try {
    const options = { apiKey: 'cursor-fixture', perPage: 1, maxPages: 3, scheduled: true };
    assert.equal((await pollTmsOpenNdrs(options)).next_page, 4);
    const sweep = await pollTmsOpenNdrs(options);
    assert.equal(sweep.created, 2);
    assert.equal(sweep.deduplicated, 1);
    assert.equal(sweep.next_page, 1);
    assert.deepEqual(pages, [1, 2, 3, 1, 4, 5]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Interrupted scheduled poll resumes at the first incomplete page without duplicating cases', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const originalFetch = globalThis.fetch;
  let interrupted = true;
  const pages: number[] = [];
  globalThis.fetch = async (url) => {
    const page = Number(new URL(String(url)).searchParams.get('page'));
    pages.push(page);
    if (page === 2 && interrupted) return Response.json({ data: [] }); // malformed success
    return Response.json({
      data: Array.from({ length: 50 }, (_, index) => makeNdr({ ndr_id: `BACKLOG-${page}-${index}`, awb: `BACKLOG-${page}-${index}` })),
      next_page: page < 3 ? page + 1 : null,
    });
  };
  try {
    const options = { apiKey: 'interrupted-poll-fixture', perPage: 50, maxPages: 3, scheduled: true };
    await assert.rejects(pollTmsOpenNdrs(options), /invalid NDR page/);
    assert.equal((await store.listCases()).length, 50);
    interrupted = false;
    const result = await pollTmsOpenNdrs(options);
    assert.equal(result.page, 2);
    assert.equal(result.next_page, 1);
    assert.equal(result.created, 100);
    assert.equal(result.deduplicated, 50);
    assert.deepEqual(pages, [1, 2, 1, 2, 3]);
    assert.equal((await store.listCases()).length, 150);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('An incomplete shared limiter response cannot spend TMS quota', async (t) => {
  const previous = process.env.REQUIRE_SHARED_REDIS;
  process.env.REQUIRE_SHARED_REDIS = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env.REQUIRE_SHARED_REDIS;
    else process.env.REQUIRE_SHARED_REDIS = previous;
  });
  let tmsRequests = 0;
  const client = new TmsClient({
    apiKey: 'synthetic-limiter-contract',
    fetchImpl: async () => {
      tmsRequests++;
      return Response.json({ valid: true, serviceable: true });
    },
    sharedRateLimiter: {
      url: 'https://redis.example.test', token: 'synthetic',
      fetchImpl: async () => Response.json({ result: null }),
    },
  });
  await assert.rejects(client.checkPincode('400013'), { status: 503, code: 'RATE_LIMITER_UNAVAILABLE' });
  assert.equal(tmsRequests, 0);
});

test('A failed import waits for its in-flight siblings before a poll can retry', { timeout: 5000 }, async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let failing = true;
  const save = store.saveCase.bind(store);
  t.mock.method(store, 'saveCase', async (c: ConversationCase) => {
    if (failing && c.awb === 'WAITING-IMPORT') {
      started.resolve();
      await release.promise;
    }
    if (failing && c.awb === 'FAILED-IMPORT') {
      await started.promise;
      throw new Error('Synthetic storage interruption');
    }
    await save(c);
  });
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [
      makeNdr({ awb: 'FAILED-IMPORT', ndr_id: 'FAILED-IMPORT' }),
      makeNdr({ awb: 'WAITING-IMPORT', ndr_id: 'WAITING-IMPORT' }),
    ],
    next_page: null,
  }));

  const options = { apiKey: 'synthetic-partial-page', maxPages: 3, perPage: 50, scheduled: true };
  let completed = false;
  const first = assert.rejects(pollTmsOpenNdrs(options), /Synthetic storage interruption/)
    .then(() => { completed = true; });
  await started.promise;
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(completed, false);
  } finally {
    release.resolve();
  }
  await first;
  assert.equal((await store.listCases()).length, 1);
  failing = false;
  const retry = await pollTmsOpenNdrs(options);
  assert.equal(retry.created, 1);
  assert.equal(retry.deduplicated, 1);
  assert.equal((await store.listCases()).length, 2);
});

test('Stale ineligible timers cannot crowd a due reminder out of the first batch', async () => {
  const store = new MemoryStore();
  setStoreForTests(store);
  const start = new Date('2026-12-24T08:00:00Z');
  const now = new Date('2026-12-24T09:00:00Z');
  const { caseRecord } = await startConversationFromNdr(makeNdr(), { source: 'demo', now: start });
  for (let n = 0; n < 100; n++) {
    await store.saveCase({
      ...caseRecord,
      conversation_id: `legacy-reminder-${n}`,
      ndr_id: `legacy-reminder-${n}`,
      awb: `legacy-reminder-${n}`,
      human_takeover: true,
      reminder_due_at: start.toISOString(),
    });
  }

  const sweep = await processAllDueReminders(now);
  assert.equal(sweep.reminders_sent, 1);
  assert.equal(sweep.skipped, 100);
  assert.equal((await store.getCase(caseRecord.conversation_id))?.status, 'REMINDER_SENT');
});


test('Hesitation and competing actions never confirm a pending write across locales', async () => {
  setStoreForTests(new MemoryStore());
  const now = new Date('2026-12-24T09:00:00Z');
  const examples = [
    ['en', 'Please send it tomorrow morning.', 'Yes, deliver tomorrow morning and cancel my order.'],
    ['hinglish', 'Kal subah bhej do.', 'Haan bhej do, pakka nahi hai.'],
    ['hi', 'यह ऑर्डर रद्द कीजिए।', 'हाँ, रद्द करें, अभी तय नहीं है।'],
    ['ta', 'வேறு இடத்தில் வாங்கிவிட்டேன், ரத்து செய்.', 'ஆம், ரத்து செய்யுங்கள், இன்னும் முடிவு செய்யவில்லை.'],
  ];
  const attempted: string[] = [];
  const client = new TmsClient({
    apiKey: 'synthetic-consent-fixture',
    disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      const parts = new URL(String(input)).pathname.split('/');
      const awb = parts[3];
      if (init?.method === 'POST') attempted.push(parts.at(-1)!);
      if (parts.at(-1) === 'reattempt') {
        return Response.json({ awb, status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-25', slot: 'morning' } });
      }
      return Response.json({ awb, status: parts.at(-1) === 'rto' ? 'RTO_CONFIRMED' : 'NDR' });
    },
  });
  const unsafe: string[] = [];
  for (const [language, proposal, ambiguous] of examples) {
    const { caseRecord } = await startConversationFromNdr(makeNdr({
      customer: { name: 'Synthetic fixture', phone: '', preferred_language: language },
    }), { source: 'demo', now });
    const send = (text: string) => handleCustomerMessage(caseRecord.conversation_id, text, { tmsClientOverride: client, now });
    assert.ok((await send(proposal)).caseRecord.pending_action, language);
    const disputed = await send(ambiguous);
    if (disputed.caseRecord.tms_action_confirmed || disputed.caseRecord.pending_action) unsafe.push(language);
    const reply = await send('Yes, correct.');
    if (reply.caseRecord.tms_action_confirmed && !unsafe.includes(language)) unsafe.push(language);
  }
  assert.deepEqual({ unsafe, attempted }, { unsafe: [], attempted: [] });
});


test('Sandbox creation retries provisioning safely and replays a saved case for the same session', { timeout: 8000 }, async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  t.mock.method(store, 'takeRateSlot', async () => true);
  const opening = Promise.withResolvers<void>();
  const continueCreate = Promise.withResolvers<void>();
  const requestKey = randomUUID();
  const syntheticTenantKey = 'fixture-only-tenant-key';
  let tenants = 0;
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/v1/sandbox/tenants') {
      tenants++;
      assert.equal(new Headers(init?.headers).has('authorization'), false);
      return tenants === 1 ? Response.json({ error: { code: 'INTERNAL' } }, { status: 500 })
        : Response.json({ api_key: syntheticTenantKey });
    }
    assert.equal(url.pathname, '/v1/sandbox/ndr');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + syntheticTenantKey);
    writes++;
    opening.resolve();
    await continueCreate.promise;
    return Response.json(makeNdr({ awb: 'SYNTHETIC_RETRY_AWB' }), { status: 201 });
  });
  const send = (cookie?: string) => createSandboxCase(new NextRequest('http://localhost/api/tms/sandbox-ndr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Synthetic fixture' }),
  }));
  const setup = await send();
  assert.equal(setup.status, 428);
  assert.equal(tenants, 0);
  const cookie = setup.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);

  const failed = await send(cookie);
  assert.equal(failed.status, 502);
  const error = await failed.json();
  assert.equal(error.code, 'sandbox_tenant_unavailable');
  assert.match(error.error, /No test case was created/);
  assert.equal(writes, 0);

  const pending = send(cookie);
  await opening.promise;
  try {
    const duplicate = await send(cookie);
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).code, 'sandbox_creation_pending');
  } finally {
    continueCreate.resolve();
  }
  const first = await pending;
  assert.equal(first.status, 201);
  const created = await first.json();
  const replay = await send(cookie);
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).case.conversation_id, created.case.conversation_id);
  assert.equal((await store.listCases()).length, 1);
  assert.equal(tenants, 2);
  assert.equal(writes, 1);
  assert.ok(!JSON.stringify(created).includes(syntheticTenantKey));
  const foreign = await getOpsCase(new NextRequest('http://localhost/', {
    headers: { cookie: `dellos_demo_session=${'b'.repeat(48)}` },
  }), { params: Promise.resolve({ id: created.case.conversation_id }) });
  assert.equal(foreign.status, 404);
});

test('An uncertain sandbox case write is sent only once and retained as unconfirmed', async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  t.mock.method(store, 'takeRateSlot', async () => true);
  const requestKey = randomUUID();
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (new URL(input).pathname === '/v1/sandbox/tenants') return Response.json({ api_key: 'synthetic-uncertain-tenant' });
    attempts++;
    throw new TypeError('Synthetic response lost after create');
  });
  const send = () => createSandboxCase(new NextRequest('http://localhost/api/tms/sandbox-ndr', {
    method: 'POST',
    headers: { 'Idempotency-Key': requestKey, cookie: `dellos_demo_session=${'c'.repeat(48)}` },
    body: '{}',
  }));
  const first = await send();
  assert.equal(first.status, 502);
  assert.equal((await first.json()).code, 'sandbox_creation_unconfirmed');
  const checked = await send();
  assert.equal(checked.status, 409);
  assert.equal((await checked.json()).code, 'sandbox_creation_unconfirmed');
  assert.equal(attempts, 1);
  assert.equal((await store.listCases()).length, 0);
});


test('Only a case owner can read retained customer text and shared projections still hide it', async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  t.mock.method(store, 'takeRateSlot', async () => true);
  const owner = `dellos_demo_session=${'4'.repeat(48)}`;
  const req = (method = 'GET', text?: string, cookie = owner) => new NextRequest('https://demo.example.test/', {
    method, headers: { cookie, 'Content-Type': 'application/json' }, ...(text ? { body: JSON.stringify({ text }) } : {}),
  });
  const ownerId = getDemoSession(req());
  const started = await startConversationFromNdr(makeNdr(), { source: 'demo', demoSessionId: ownerId });
  const ctx = { params: Promise.resolve({ id: started.caseRecord.conversation_id }) };
  const text = 'Could you come in the morning? My email is fixture@example.test.';
  const sent = await sendDemoChat(req('POST', text), ctx);
  assert.equal(sent.status, 200);
  const sentCase = (await sent.json()).case;
  assert.equal(sentCase.messages.find((m: ChatMessage) => m.role === 'customer').text,
    'Could you come in the morning? My email is [EMAIL_REDACTED].');
  const view = await getOpsCase(req(), ctx);
  assert.match(view.headers.get('Cache-Control') ?? '', /no-store/);
  assert.equal((await view.json()).case.messages.find((m: ChatMessage) => m.role === 'customer').text,
    'Could you come in the morning? My email is [EMAIL_REDACTED].');
  assert.equal((await getOpsCase(req('GET', undefined, `dellos_demo_session=${'5'.repeat(48)}`), ctx)).status, 404);
  const projected = (await store.listCases(ownerId))[0];
  assert.doesNotMatch(JSON.stringify(projected), /Could you come|fixture@example/);
  const legacy = { ...projected, protected_address_data: undefined };
  assert.match(sanitizeCase(legacy, true).messages.find((m) => m.role === 'customer')!.text, /unavailable/i);
});

test('A prepaid payment claim reads trusted mode and keeps the sandbox receipt unverified', async () => {
  setStoreForTests(new MemoryStore());
  const ndr = makeNdr({ reason_code: 'COD_NOT_READY' });
  const shipment = { awb: ndr.awb, status: 'NDR', payment_mode: 'COD', payment_link: 'https://pay.dellivery.example/synthetic' };
  let writes = 0, reads = 0;
  const client = new TmsClient({ apiKey: 'test-payment-followup', disableWaitForTests: true,
    fetchImpl: async (_path, init) => {
      if (init?.method === 'POST') { writes++; shipment.payment_mode = 'PREPAID_PENDING'; }
      else reads++;
      return Response.json(shipment);
    } });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo' });
  const send = (text: string) => handleCustomerMessage(caseRecord.conversation_id, text, { tmsClientOverride: client });
  assert.equal((await send('Please send a UPI link')).caseRecord.pending_action?.type, 'prepaid');
  const link = await send('Yes, correct');
  assert.match(link.messages[0].text, /Simulated payment link/);
  const pending = await send('I completed the payment just now.');
  assert.match(pending.messages[0].text, /payment pending/);
  assert.equal(pending.caseRecord.status, 'RESOLVED_PREPAID');
  shipment.payment_mode = 'PREPAID';
  const prepaid = await send('I paid online.');
  assert.match(prepaid.messages[0].text, /could not verify a payment receipt/i);
  assert.equal(writes, 1);
  assert.equal(reads, 2);
});

test('A confirmed structured address cannot submit the same correction twice', async () => {
  setStoreForTests(new MemoryStore());
  const ndr = makeNdr({ reason_code: 'ADDRESS_ISSUE' });
  const address = { line1: '14 Fixture Place', city: 'Mumbai', landmark: 'Test Archive', pincode: '400013' };
  let writes = 0;
  const client = new TmsClient({ apiKey: 'test-address-repeat', disableWaitForTests: true,
    fetchImpl: async (input, init) => {
      if (String(input).includes('/pincodes/')) return Response.json({ valid: true, serviceable: true });
      if (init?.method === 'POST') writes++;
      return Response.json({ awb: ndr.awb, address });
    } });
  const { caseRecord } = await startConversationFromNdr(ndr, { source: 'demo' });
  const submit = () => handleCustomerMessage(caseRecord.conversation_id, 'Address details submitted privately.', {
    addressInput: address, tmsClientOverride: client,
  });
  assert.equal((await submit()).caseRecord.pending_action?.type, 'address_update');
  const done = await handleCustomerMessage(caseRecord.conversation_id, 'Yes, correct', { tmsClientOverride: client });
  assert.equal(done.caseRecord.status, 'RESOLVED_ADDRESS');
  assert.match(done.caseRecord.next_recommended_action ?? '', /Review courier status separately/);
  const replay = await submit();
  assert.equal(replay.caseRecord.pending_action, null);
  assert.equal(replay.caseRecord.status, 'RESOLVED_ADDRESS');
  assert.equal(writes, 1);
});

test('Browser polling distinguishes missing credentials, rejected keys and malformed pages from safe retries', async (t) => {
  const store = new MemoryStore();
  setStoreForTests(store);
  t.mock.method(store, 'takeRateSlot', async () => true);
  let malformed = true;
  const pages: number[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (new Headers(init?.headers).get('Authorization') === 'Bearer synthetic-rejected') {
      return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 });
    }
    const page = Number(new URL(input).searchParams.get('page'));
    pages.push(page);
    if (page === 2 && malformed) return Response.json({ data: [] });
    return Response.json({ data: [makeNdr({ awb: `POLL-QA-${page}`, ndr_id: `QA-${page}` })], next_page: page === 1 ? 2 : null });
  });
  const send = (body: object) => pollDemoTms(new NextRequest('https://demo.example.test/api/tms/poll', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: `dellos_demo_session=${'6'.repeat(48)}` }, body: JSON.stringify(body),
  }));
  assert.equal((await (await send({})).json()).code, 'sandbox_key_required');
  const rejected = await send({ api_key: 'synthetic-rejected' });
  assert.equal(rejected.status, 401);
  assert.equal((await rejected.json()).code, 'sandbox_key_rejected');
  const options = { api_key: 'synthetic-poll-safe-retry', max_pages: 2 };
  const invalid = await send(options);
  assert.equal((await invalid.json()).code, 'sandbox_feed_invalid');
  malformed = false;
  const retried = await send(options);
  assert.deepEqual(await retried.json(), { fetched: 2, created: 1, deduplicated: 1 });
  assert.deepEqual(pages, [1, 2, 1, 2]);
});


test('Reminder wording and eligibility switch at the due time without permitting a second reminder', async () => {
  setStoreForTests(new MemoryStore());
  const start = new Date('2026-12-24T08:00:00Z');
  const { caseRecord } = await startConversationFromNdr(makeNdr(), { source: 'demo', now: start });
  const due = Date.parse(caseRecord.reminder_due_at!);
  const before = getReminderAction(caseRecord, due - 75_000);
  assert.equal(before.action, 'skipped');
  assert.match(describeReminder(before, due - 75_000), /available in 1m 15s .*IST/);
  assert.equal(getReminderAction(caseRecord, due - 1).action, 'skipped');
  const ready = getReminderAction(caseRecord, due);
  assert.equal(ready.action, 'sent_reminder');
  assert.match(describeReminder(ready, due), /single reminder/);
  const following = { ...caseRecord, reminder_sent: true, handoff_due_at: new Date(due + 120_000).toISOString() };
  const wait = getReminderAction(following, due + 60_000);
  assert.equal(wait.action, 'skipped');
  assert.match(describeReminder(wait, due + 60_000), /Reminder sent. Handoff in 1m 0s/);
  assert.equal(getReminderAction(following, due + 120_000).action, 'handed_to_ops');
  const actedAt = due + 120_000;
  for (const [data, expected] of [
    [{ opted_out: true }, /opted out/i],
    [{ status: 'RESOLVED_REATTEMPT' }, /closed/i],
    [{ status: 'HANDED_TO_OPS' }, /handed to ops/i],
    [{ human_takeover: true }, /paused during human takeover/i],
    [{ messages: [{ id: 'fixture', role: 'customer', text: 'Thanks.', at: start.toISOString() }] }, /Customer replied/i],
  ] as const) {
    const candidate = { ...caseRecord, ...data } as ConversationCase;
    const eligibility = getReminderAction(candidate, actedAt);
    assert.equal(eligibility.action, 'skipped');
    assert.match(describeReminder(eligibility, actedAt), expected);
  }
});

test('Recorded city counts match an exact city filter across active and historical cases', async () => {
  setStoreForTests(new MemoryStore());
  async function row(awb: string, city: string, status?: ConversationCase['status']) {
    const { caseRecord } = await startConversationFromNdr(makeNdr({
      awb, address: { ...makeNdr().address, city },
    }), { source: 'demo' });
    return { ...caseRecord, status: status ?? caseRecord.status };
  }
  const rows = [
    await row('BLR1', 'Bengaluru'),
    await row('BLR2', '  bengaluru ', 'NEEDS_ATTENTION'),
    await row('BLR3', 'Bengaluru', 'RESOLVED_ADDRESS'),
    await row('BOM1', 'Mumbai'),
    await row('UNKNOWN1', ''),
  ];
  const filters: QueueFilters = { view: 'active', sort: 'priority', query: '', issue: '', language: '', brand: '', city: 'bengaluru', stage: null };
  assert.deepEqual(getCaseCities(rows), [
    { key: 'bengaluru', label: 'Bengaluru', active: 2 },
    { key: 'mumbai', label: 'Mumbai', active: 1 },
  ]);
  assert.deepEqual(getCaseQueue(rows, filters, Date.now()).map((r) => r.awb), ['BLR2', 'BLR1']);
  assert.deepEqual(getCaseQueue(rows, { ...filters, view: 'history' }, Date.now()).map((r) => r.awb), ['BLR3']);
  assert.deepEqual(getCaseQueue(rows, { ...filters, view: 'attention' }, Date.now()).map((r) => r.awb), ['BLR2']);
});
