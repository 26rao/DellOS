import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_CONFIGS } from '../src/lib/config';
import { handleCustomerMessage, startConversationFromNdr } from '../src/lib/orchestrator';
import { addIstDays, maskPiiInText } from '../src/lib/safety';
import { showcaseTimeline, type ShowcaseCase, type ShowcaseEvent, type ShowcaseResult } from '../src/lib/showcase-types';
import { MemoryStore, setStoreForTests } from '../src/lib/store';
import { createSandboxTenant, TmsApiError, TmsClient } from '../src/lib/tms-client';
import type { PendingAction, ReasonCode, TmsNdrEvent, TmsShipment } from '../src/lib/types';

const baseUrl = 'https://d2fx6o52qv8n2b.cloudfront.net';
const pilotCities = new Set(['Bengaluru', 'Chennai', 'Coimbatore', 'Delhi', 'Hyderabad', 'Jaipur', 'Lucknow', 'Mumbai', 'Patna', 'Pune']);
const scenarios: { action: ShowcaseCase['slug']; issue: ReasonCode; request: (date: string) => string }[] = [
  { action: 'reattempt', issue: 'CUSTOMER_NOT_REACHABLE', request: (date) => `Please reattempt delivery on ${date} in the morning.` },
  { action: 'prepaid', issue: 'COD_NOT_READY', request: () => 'I do not have cash. Please send me a link to pay online.' },
  { action: 'rto', issue: 'CUSTOMER_REFUSED', request: () => 'Please cancel this order and return it to the sender.' },
];

function evidence(action: ShowcaseCase['slug'], before: TmsShipment, after: TmsShipment, proposed: PendingAction): ShowcaseResult {
  if (after.awb !== before.awb) throw new Error('Shipment identity changed');
  if (action === 'reattempt' && !before.next_attempt && after.status === 'REATTEMPT_SCHEDULED'
      && after.next_attempt?.date === proposed.payload.date && after.next_attempt?.slot === 'morning'
      && proposed.payload.slot === 'morning' && after.next_attempt?.date) {
    return { action, status: after.status, date: after.next_attempt.date, slot: 'morning' };
  }
  if (action === 'prepaid' && before.payment_mode === 'COD' && after.payment_mode === 'PREPAID_PENDING' && after.payment_link) {
    return { action, status: after.payment_mode };
  }
  if (action === 'rto' && before.status !== 'RTO_CONFIRMED' && after.status === 'RTO_CONFIRMED') {
    return { action, status: after.status };
  }
  throw new Error('Read-back did not verify the requested state change');
}

function safeTranscriptText(text: string, ndr: TmsNdrEvent): string {
  const replaceIdentities = [
    [ndr.awb, '[shipment]'], [ndr.ndr_id, '[exception]'], [ndr.customer.name, '[customer]'],
    [ndr.customer.phone, '[phone omitted]'], [ndr.address.line1, '[street omitted]'],
    [ndr.address.landmark, '[landmark omitted]'], [ndr.address.pincode, '[pincode omitted]'],
  ] as const;
  let safe = text.replace(/https?:\/\/[^\s<>]+/gi, '[sandbox link omitted]');
  for (const [privateValue, label] of replaceIdentities) {
    if (privateValue) safe = safe.replaceAll(privateValue, label);
  }
  return maskPiiInText(safe);
}

let phase = 'initialization';
async function main() {
  if (!process.argv.includes('--capture-disposable-tenant')) {
    throw new Error('Explicit disposable capture flag required');
  }
  // Keep the run in memory, even when executed from a workstation with production config.
  process.env.TMS_BASE_URL = baseUrl;
  process.env.TMS_API_KEY = '';
  process.env.UPSTASH_REDIS_REST_URL = '';
  process.env.UPSTASH_REDIS_REST_TOKEN = '';
  process.env.REQUIRE_SHARED_REDIS = 'false';
  process.env.ADDRESS_DATA_KEY = randomBytes(32).toString('base64');
  setStoreForTests(new MemoryStore());
  // Stdout contains only the allowlisted candidate artifact. Suppress case-level diagnostics.
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};

  phase = 'tenant provisioning';
  const { api_key: apiKey } = await createSandboxTenant('dellos-readonly-showcase', baseUrl);
  const client = new TmsClient({ apiKey, baseUrl });
  phase = 'seed selection';
  const records = await client.listOpenNdrs({ maxPages: 3, perPage: 50 });
  records.sort((a, b) => Number(b.customer?.preferred_language === 'en') - Number(a.customer?.preferred_language === 'en'));
  const now = new Date();
  const date = [1, 2, 3].map((days) => addIstDays(days, now)).find((day) => day.dayOfWeek !== 0)!.dateStr;
  const selected: ShowcaseCase[] = [];

  for (const scenario of scenarios) {
    phase = `${scenario.action} case selection`;
    const ndr = records.find((candidate) => candidate.reason_code === scenario.issue
      && (scenario.action !== 'prepaid' || candidate.payment_mode === 'COD')
      && Object.hasOwn(DEFAULT_BRAND_CONFIGS, candidate.brand) && pilotCities.has(candidate.address?.city)
      && selected.every((example) => example.brand !== candidate.brand && example.city !== candidate.address.city));
    if (!ndr) throw new Error('No suitable record in the sandbox feed');
    const before = await client.getShipment(ndr.awb);
    if (before.awb !== ndr.awb) throw new Error('Unexpected shipment identity');

    phase = `${scenario.action} conversation and confirmation`;
    const started = await startConversationFromNdr(ndr, { source: 'demo', demoSessionId: 'offline-showcase-capture', tmsApiKey: apiKey });
    const id = started.caseRecord.conversation_id;
    const { caseRecord: proposedCase } = await handleCustomerMessage(id, scenario.request(date));
    const proposal = proposedCase.pending_action;
    if (proposal?.type !== scenario.action || proposedCase.tms_action_confirmed) throw new Error('Expected an explicit unconfirmed proposal');
    const { caseRecord: final } = await handleCustomerMessage(id, 'Yes, correct.');
    if (!final.tms_action_confirmed || final.last_write_outcome?.status !== 'confirmed' || final.last_write_outcome.action !== scenario.action) {
      throw new Error('Application did not record the confirmed write');
    }

    phase = `${scenario.action} independent shipment read-back`;
    const result = evidence(scenario.action, before, await client.getShipment(ndr.awb), proposal);
    const timeline = final.timeline.flatMap(({ event, at }) => Object.hasOwn(showcaseTimeline, event) ? [{ event: event as ShowcaseEvent, at }] : []);
    if (!timeline.some(({ event }) => event === 'CUSTOMER_CONFIRMED_ACTION')
        || !timeline.some(({ event }) => event === 'TMS_WRITE_CONFIRMED' || event === 'TMS_WRITE_RECONCILED_CONFIRMED')) {
      throw new Error('Recorded timeline does not support the showcase');
    }
    const conversation = final.messages.flatMap(({ role, text, at }) => role === 'agent' || role === 'customer'
      ? [{ role, text: safeTranscriptText(text, ndr), at }] : []);
    selected.push({ slug: scenario.action, issue: scenario.issue, brand: ndr.brand, city: ndr.address.city,
      verifiedAt: new Date().toISOString(), conversation, timeline, result });
  }

  phase = 'public artifact review';
  const artifact = JSON.stringify(selected, null, 2);
  if (artifact.includes(apiKey) || /https?:\/\/|\bconv_[a-f0-9]+|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(artifact)) {
    throw new Error('Unexpected private identifier in the artifact');
  }
  process.stdout.write(`${artifact}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`Showcase capture failed at ${phase}${error instanceof TmsApiError ? ` (TMS HTTP ${error.status})` : ''}.\n`);
  process.exitCode = 1;
});
