import type { ConversationCase, TmsNdrEvent } from './types';

export const exampleLimit = 6;

// Only select complete records from the open sandbox feed. No fields are supplied by the browser.
export function selectSandboxExamples(events: TmsNdrEvent[], existing: ConversationCase[]) {
  const issues = new Set(existing.map((c) => c.reason_code));
  const brands = new Set(existing.map((c) => c.brand));
  const cities = new Set(existing.map((c) => c.address?.city));
  const ndrs = new Set(existing.map((c) => c.ndr_id));
  const awbs = new Set(existing.map((c) => c.awb));
  const validLabel = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
  let candidates = events.filter((event) => event && validLabel(event.ndr_id) && validLabel(event.awb)
    && validLabel(event.reason_code) && validLabel(event.brand) && validLabel(event.address?.city)
    && validLabel(event.customer?.name) && !ndrs.has(event.ndr_id) && !awbs.has(event.awb));
  const selected: TmsNdrEvent[] = [];
  const score = (event: TmsNdrEvent) => 4 * Number(!issues.has(event.reason_code))
    + 2 * Number(!cities.has(event.address.city)) + Number(!brands.has(event.brand));
  while (candidates.length && selected.length + existing.length < exampleLimit) {
    const event = candidates.reduce((best, next) => score(next) > score(best) ? next : best);
    selected.push(event);
    issues.add(event.reason_code);
    brands.add(event.brand);
    cities.add(event.address.city);
    candidates = candidates.filter((other) => other.ndr_id !== event.ndr_id && other.awb !== event.awb);
  }
  return selected;
}
