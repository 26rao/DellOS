import { handleCustomerMessage, processCaseReminder } from '../src/lib/orchestrator';
import { getStore } from '../src/lib/store';
import { TmsClient } from '../src/lib/tms-client';

const pausedFetches: Array<() => void> = [];
const clock = new Date('2026-12-24T09:00:00Z');
const tms = new TmsClient({
  apiKey: 'concurrency-fixture',
  disableWaitForTests: true,
  maxRetries: 0,
  fetchImpl: async (input) => {
    const path = new URL(String(input)).pathname;
    await new Promise<void>((resolve) => {
      pausedFetches.push(resolve);
      process.send?.({ call: path.split('/').at(-1) });
    });
    if (path.includes('/pincodes/')) return Response.json({ valid: true, serviceable: true });
    const awb = decodeURIComponent(path.split('/')[3]);
    return Response.json(path.endsWith('/opt-out')
      ? { awb, opted_out: true }
      : { awb, status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-25', slot: 'morning' } });
  },
});

process.on('message', async (msg: { id?: string; text?: string; release?: boolean }) => {
  if (msg.release) {
    pausedFetches.shift()?.();
    return;
  }
  try {
    if (!msg.id) throw new Error('Case required.');
    const result = msg.text
      ? await handleCustomerMessage(msg.id, msg.text, { now: clock, tmsClientOverride: tms })
      : await processCaseReminder(msg.id, { now: clock });
    process.send?.({ done: true, result });
  } catch (error) {
    process.send?.({ done: true, error: error instanceof Error ? error.message : String(error) });
  }
});

process.send?.({ ready: getStore().backend });
