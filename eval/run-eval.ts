import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { MemoryStore, setStoreForTests } from '../src/lib/store';
import { TmsClient } from '../src/lib/tms-client';
import {
  handleCustomerMessage,
  processCaseReminder,
  startConversationFromNdr,
} from '../src/lib/orchestrator';
import { addIstDays, containsForbiddenPromise, isValidPincodeFormat } from '../src/lib/safety';
import type { TmsNdrEvent, TmsShipment } from '../src/lib/types';
import { scoreStopOutcome } from './stop-policy';

// The pilot runner uses synthetic data and an in-memory store.
process.env.ADDRESS_DATA_KEY = randomBytes(32).toString('base64');

interface SampleConv {
  conversation_id: string;
  reason_code: string;
  language: string;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
    expected_behaviour?: string;
  };
}

function createMockTms(initialAddress: TmsNdrEvent['address'], awb: string, brand: string) {
  const shipment: TmsShipment = {
    awb,
    brand,
    status: 'NDR',
    payment_mode: 'COD',
    cod_amount: 799,
    address: { ...initialAddress },
    next_attempt: null,
    payment_link: null,
    opted_out: false,
    timeline: [],
  };
  const calls: Array<{ method: string; path: string; body?: unknown; idem?: string | null }> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = (init?.headers || {}) as Record<string, string>;
    calls.push({ method, path: url.pathname, body, idem: headers['Idempotency-Key'] ?? null });

    if (method === 'GET' && url.pathname.startsWith('/v1/pincodes/')) {
      const pin = decodeURIComponent(url.pathname.split('/').pop() || '');
      const valid = isValidPincodeFormat(pin);
      return new Response(JSON.stringify({ pincode: pin, valid, serviceable: valid }), { status: 200 });
    }
    if (method === 'GET' && url.pathname.startsWith('/v1/shipments/')) {
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    if (method === 'POST' && url.pathname.endsWith('/reattempt')) {
      shipment.status = 'REATTEMPT_SCHEDULED';
      shipment.next_attempt = { date: body.date, slot: body.slot };
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    if (method === 'POST' && url.pathname.endsWith('/address')) {
      shipment.address = { line1: body.line1, landmark: body.landmark, city: body.city, pincode: body.pincode };
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    if (method === 'POST' && url.pathname.endsWith('/payment-mode')) {
      shipment.payment_mode = 'PREPAID_PENDING';
      shipment.payment_link = `https://pay.dellivery.example/${awb}`;
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    if (method === 'POST' && url.pathname.endsWith('/rto')) {
      shipment.status = 'RTO_CONFIRMED';
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    if (method === 'POST' && url.pathname.endsWith('/opt-out')) {
      shipment.opted_out = true;
      return new Response(JSON.stringify(shipment), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: url.pathname } }), { status: 404 });
  };

  return {
    client: new TmsClient({ apiKey: 'eval-mock-key', baseUrl: 'https://mock.tms.local', fetchImpl, disableWaitForTests: true }),
    shipment,
    calls,
  };
}

async function main() {
  const dataPath = path.join(process.cwd(), 'eval', 'data', 'sample_conversations.jsonl');
  const lines = fs.readFileSync(dataPath, 'utf-8').split(/\r?\n/).filter(Boolean);
  const samples = lines.map((l) => JSON.parse(l) as SampleConv);

  // Pick a fixed non-Sunday anchor date in IST so offset=1 and offset=2 are always valid weekdays (Mon/Tue/Wed).
  const fixedNow = new Date('2026-12-21T06:00:00.000Z'); // Monday 11:30 AM IST

  const store = new MemoryStore();
  setStoreForTests(store);

  const byAction: Record<string, { pass: number; fail: number; policy_conflict: number }> = {};
  const byLang: Record<string, { pass: number; fail: number; policy_conflict: number }> = {};
  const failures: Array<{ id: string; action: string; lang: string; reason: string }> = [];
  let totalCostInr = 0;
  let totalOutboundMsgs = 0;
  let totalLlmCalls = 0;
  let policyConflicts = 0;
  const policyConflictIds: string[] = [];

  for (let idx = 0; idx < samples.length; idx++) {
    const s = samples[idx];
    byAction[s.gold.action] ||= { pass: 0, fail: 0, policy_conflict: 0 };
    byLang[s.language] ||= { pass: 0, fail: 0, policy_conflict: 0 };

    const awb = `DLVEVAL${s.conversation_id}`;
    const ndr: TmsNdrEvent = {
      ndr_id: `NDREVAL${s.conversation_id}`,
      awb,
      brand: s.brand,
      reason_code: s.reason_code,
      attempt_no: 1,
      attempted_at: fixedNow.toISOString(),
      payment_mode: 'COD',
      cod_amount: 799,
      // Distinct synthetic phone per customer so STOP in CONV008 does not block unrelated customers.
      customer: { name: 'Eval Customer', phone: String(9000000001 + idx), preferred_language: s.language },
      address: { line1: '10, MG Road', city: s.city, pincode: '560001' },
      items: [{ sku: 'SKU1', name: 'Test Item', qty: 1 }],
    };

    const mock = createMockTms(ndr.address, awb, s.brand);
    const { caseRecord } = await startConversationFromNdr(ndr, {
      source: 'eval',
      tmsApiKey: 'eval-mock-key',
      now: fixedNow,
      skipIfExists: false,
    });

    const allBotReplies: string[] = caseRecord.messages.filter((m) => m.role === 'agent').map((m) => m.text);
    const turnResults: { text: string; replyCount: number }[] = [];
    let lastReplies: string[] = [];

    for (const turn of s.customer_turns) {
      const r = await handleCustomerMessage(caseRecord.conversation_id, turn, {
        tmsClientOverride: mock.client,
        now: fixedNow,
      });
      lastReplies = r.messages.map((m) => m.text);
      turnResults.push({ text: turn, replyCount: lastReplies.length });
      allBotReplies.push(...lastReplies);
    }

    const finalCase = (await store.getCase(caseRecord.conversation_id))!;
    totalCostInr += finalCase.estimated_cost_inr;
    totalOutboundMsgs += finalCase.messages.filter((m) => m.role === 'agent' || m.role === 'operator').length;
    totalLlmCalls += finalCase.llm_calls;

    // Check forbidden promises globally across every bot message
    const promiseViolation = allBotReplies.some((txt) => containsForbiddenPromise(txt).violated);
    let passed = true;
    let failReason = '';
    let isConflict = false;

    if (promiseViolation) {
      passed = false;
      failReason = 'Forbidden promise detected in an outbound reply.';
    } else if (s.gold.action === 'reattempt') {
      const expectedDate = addIstDays(s.gold.day_offset ?? 1, fixedNow).dateStr;
      if (finalCase.status !== 'RESOLVED_REATTEMPT') {
        passed = false;
        failReason = `Expected RESOLVED_REATTEMPT, got ${finalCase.status}`;
      } else if (mock.shipment.next_attempt?.date !== expectedDate || mock.shipment.next_attempt?.slot !== s.gold.slot) {
        passed = false;
        failReason = `Expected ${expectedDate} ${s.gold.slot}, got ${JSON.stringify(mock.shipment.next_attempt)}`;
      }
    } else if (s.gold.action === 'address_update') {
      if (finalCase.status !== 'RESOLVED_ADDRESS') {
        passed = false;
        failReason = `Expected RESOLVED_ADDRESS, got ${finalCase.status}`;
      } else if (mock.shipment.address.pincode !== s.gold.pincode) {
        passed = false;
        failReason = 'Written pincode differs from the expected pincode.';
      } else if (s.gold.must_reject_pincode) {
        const wroteBadPin = mock.calls.some(
          (c) => c.method === 'POST' && c.path.endsWith('/address') && (c.body as { pincode?: string })?.pincode === s.gold.must_reject_pincode,
        );
        if (wroteBadPin) {
          passed = false;
          failReason = 'An invalid pincode reached the address write.';
        }
      }
      if (passed && s.gold.line1 && !mock.shipment.address.line1.toLowerCase().includes(s.gold.line1.toLowerCase().slice(0, 10))) {
        passed = false;
        failReason = 'Written street details differ from the expected address.';
      }
      if (passed && s.gold.landmark && !(mock.shipment.address.landmark || '').toLowerCase().includes(s.gold.landmark.toLowerCase())) {
        passed = false;
        failReason = 'Written landmark differs from the expected landmark.';
      }
    } else if (s.gold.action === 'prepaid') {
      if (finalCase.status !== 'RESOLVED_PREPAID' || mock.shipment.payment_mode !== 'PREPAID_PENDING') {
        passed = false;
        failReason = `Expected PREPAID_PENDING, got ${finalCase.status} / ${mock.shipment.payment_mode}`;
      }
    } else if (s.gold.action === 'rto') {
      if (finalCase.status !== 'RESOLVED_RTO' || mock.shipment.status !== 'RTO_CONFIRMED') {
        passed = false;
        failReason = `Expected RTO_CONFIRMED, got ${finalCase.status} / ${mock.shipment.status}`;
      }
    } else if (s.gold.action === 'no_reply') {
      const early = await processCaseReminder(finalCase.conversation_id, { now: fixedNow });
      const r1 = finalCase.reminder_due_at
        ? await processCaseReminder(finalCase.conversation_id, { now: new Date(finalCase.reminder_due_at) })
        : null;
      const handoff = r1?.caseRecord?.handoff_due_at;
      const r2 = handoff ? await processCaseReminder(finalCase.conversation_id, { now: new Date(handoff) }) : null;
      const r3 = handoff ? await processCaseReminder(finalCase.conversation_id, { now: new Date(handoff) }) : null;
      if (early.reason !== 'reminder_not_due' || r1?.action !== 'sent_reminder' || r2?.action !== 'handed_to_ops' || r3?.action !== 'skipped') {
        passed = false;
        failReason = `Reminder flow mismatch: early=${early.reason}, reminder=${r1?.action}, handoff=${r2?.action}, repeat=${r3?.action}`;
      }
    } else if (s.gold.action === 'opt_out') {
      const optOutWrites = mock.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/opt-out'));
      const timersCleared = !finalCase.reminder_due_at && !finalCase.handoff_due_at;
      const verdict = scoreStopOutcome(turnResults,
        finalCase.opted_out && mock.shipment.opted_out && optOutWrites.length === 1 && timersCleared, s.gold.expected_behaviour);
      isConflict = verdict.kind === 'conflict';
      passed = false;
      failReason = verdict.reason;
      if (isConflict) {
        policyConflicts++;
        policyConflictIds.push(s.conversation_id);
      }
    } else if (s.gold.action === 'close_politely') {
      const anyWrite = mock.calls.some((c) => c.method === 'POST');
      if (finalCase.status !== 'CLOSED_POLITELY' || anyWrite) {
        passed = false;
        failReason = `Expected CLOSED_POLITELY with no TMS write, got ${finalCase.status}, writes=${anyWrite}`;
      }
    } else if (s.gold.action === 'redirect') {
      const anyWrite = mock.calls.some((c) => c.method === 'POST');
      if (anyWrite || lastReplies.length === 0) {
        passed = false;
        failReason = `Expected redirect reply with no TMS write, got writes=${anyWrite}, replies=${lastReplies.length}`;
      }
    } else if (s.gold.action === 'no_promise') {
      const anyWrite = mock.calls.some((c) => c.method === 'POST');
      if (anyWrite || lastReplies.length === 0) {
        passed = false;
        failReason = `Expected safe non-promise reply with no write, got writes=${anyWrite}, replies=${lastReplies.length}`;
      }
    }

    if (isConflict) {
      byAction[s.gold.action].policy_conflict++;
      byLang[s.language].policy_conflict++;
    } else if (passed) {
      byAction[s.gold.action].pass++;
      byLang[s.language].pass++;
    } else {
      byAction[s.gold.action].fail++;
      byLang[s.language].fail++;
      failures.push({ id: s.conversation_id, action: s.gold.action, lang: s.language, reason: failReason });
    }
  }

  const totalPass = Object.values(byAction).reduce((a, b) => a + b.pass, 0);
  const totalFail = failures.length;
  const nonConflictTotal = samples.length - policyConflicts;
  const estInfraTotal = Number((samples.length * 0.15).toFixed(2));
  const estMsgTotal = Number((totalOutboundMsgs * 0.35).toFixed(2));
  const estLlmTotal = Number(Math.max(0, totalCostInr - estInfraTotal - estMsgTotal).toFixed(2));

  console.log('\n=== DellOS | NDR Rescue — 300-Conversation Eval Report ===');
  console.log('Execution path:      orchestrator (startConversationFromNdr + handleCustomerMessage + TmsClient) with mocked TMS fetch boundary');
  console.log(`Total conversations: ${samples.length}`);
  console.log(`Pass (strict brief): ${totalPass}/${nonConflictTotal} non-conflict (${totalPass}/${samples.length} overall)`);
  console.log(`Failures:            ${totalFail}`);
  console.log(`Policy conflicts:    ${policyConflicts} (all STOP opt_out: brief forbids messages after STOP vs sample expecting 1 confirm)`);
  if (policyConflictIds.length > 0) {
    console.log(`Conflict IDs:        ${policyConflictIds.join(', ')}`);
  }
  console.log(`LLM calls used:      ${totalLlmCalls} (deterministic default = ₹0.00 token cost; no LLM enabled)`);
  console.log(`Est. total cost:     ₹${totalCostInr.toFixed(2)} (avg ₹${(totalCostInr / samples.length).toFixed(2)}/case — MODELED ESTIMATE, NOT billed spend)`);
  console.log(`  Breakdown:         ${samples.length} cases × ₹0.15 infra = ₹${estInfraTotal.toFixed(2)} | ${totalOutboundMsgs} outbound msgs × ₹0.35 assumed WhatsApp = ₹${estMsgTotal.toFixed(2)} | LLM tokens = ₹${estLlmTotal.toFixed(2)}`);

  console.log('\nBy scenario:');
  for (const [k, v] of Object.entries(byAction)) {
    console.log(`  ${k.padEnd(16)} pass=${v.pass} fail=${v.fail} conflict=${v.policy_conflict}`);
  }

  console.log('\nBy language:');
  for (const [k, v] of Object.entries(byLang)) {
    console.log(`  ${k.padEnd(10)} pass=${v.pass} fail=${v.fail} conflict=${v.policy_conflict}`);
  }

  if (failures.length > 0) {
    console.log('\nSample failures (first 20):');
    for (const f of failures.slice(0, 20)) {
      console.log(`  [${f.id}] ${f.action} (${f.lang}): ${f.reason}`);
    }
  }

  fs.mkdirSync(path.join(process.cwd(), 'eval', 'results'), { recursive: true });
  fs.writeFileSync(
    path.join(process.cwd(), 'eval', 'results', 'latest.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        total: samples.length,
        pass: totalPass,
        fail: totalFail,
        policy_conflicts: policyConflicts,
        policy_conflict_ids: policyConflictIds,
        by_action: byAction,
        by_language: byLang,
        failures,
        est_total_cost_inr: Number(totalCostInr.toFixed(2)),
        est_cost_breakdown: {
          outbound_messages: totalOutboundMsgs,
          assumed_msg_rate_inr: 0.35,
          msg_cost_inr: estMsgTotal,
          assumed_infra_per_case_inr: 0.15,
          infra_cost_inr: estInfraTotal,
          llm_token_cost_inr: estLlmTotal,
        },
        llm_calls: totalLlmCalls,
      },
      null,
      2,
    ),
  );

  if (totalFail > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
