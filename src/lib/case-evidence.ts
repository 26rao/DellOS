import type { ConversationCase } from './types';

const attentionStatuses = new Set(['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN']);

export function needsCaseAttention(c: Pick<ConversationCase, 'status' | 'opted_out' | 'final_delivery_status' | 'human_takeover' | 'last_write_outcome'>): boolean {
  return !c.opted_out && !c.final_delivery_status && (attentionStatuses.has(c.status) || c.human_takeover || c.last_write_outcome?.status === 'uncertain');
}

export function summarizeOperations<T extends Pick<ConversationCase, 'status' | 'opted_out' | 'final_delivery_status' | 'human_takeover' | 'last_write_outcome' | 'pending_action'>>(cases: readonly T[]) {
  return {
    attention: cases.filter(needsCaseAttention),
    confirmations: cases.filter((c) => c.status === 'AWAITING_CONFIRMATION' && c.pending_action
      && !c.opted_out && !c.final_delivery_status && !needsCaseAttention(c)),
  };
}

export function actionRequest(action: unknown, date?: unknown, slot?: unknown): string | null {
  switch (action) {
    case 'reattempt':
      return typeof date === 'string' && typeof slot === 'string' ? `Reattempt ${date} · ${slot}` : 'Schedule another delivery attempt';
    case 'address_update': return 'Correct the delivery address';
    case 'prepaid': return 'Switch to prepaid payment';
    case 'rto': return 'Return the shipment to sender';
    default: return null;
  }
}

export function requestEvidence(c: Pick<ConversationCase, 'opted_out' | 'pending_action' | 'timeline' |
  'tms_action_confirmed' | 'last_write_outcome' | 'tms_next_attempt' | 'messages'>): string {
  if (c.opted_out) return 'Stop sending messages';
  if (c.pending_action) {
    const { type, payload } = c.pending_action;
    return actionRequest(type, payload.date, payload.slot) ?? 'Awaiting confirmation';
  }
  const confirmed = c.timeline.findLast((event) => event.event === 'CUSTOMER_CONFIRMED_ACTION')?.detail;
  const labelPrefix = 'Confirmed request: ';
  if (confirmed?.startsWith(labelPrefix)) return confirmed.slice(labelPrefix.length);
  if (c.tms_action_confirmed && c.tms_next_attempt) {
    return actionRequest('reattempt', c.tms_next_attempt.date, c.tms_next_attempt.slot) ?? 'Schedule another delivery attempt';
  }
  return actionRequest(c.last_write_outcome?.action) ?? c.messages.findLast((m) => m.role === 'customer')?.text ?? 'No reply yet';
}

type OutreachCase = Pick<ConversationCase, 'attempted_at' | 'attempt_time_recorded' | 'created_at' | 'messages'>;

export function outreachEvidence(c: OutreachCase) {
  const first = c.messages.find((m) => m.role === 'agent' || m.role === 'operator');
  const attemptedAt = Date.parse(c.attempted_at);
  const createdAt = Date.parse(c.created_at);
  // Older intake used created_at as the fallback for an absent attempt timestamp.
  const knownAttempt = c.attempt_time_recorded ?? (attemptedAt !== createdAt);
  const dueAt = knownAttempt && Number.isFinite(attemptedAt) && attemptedAt <= createdAt
    ? attemptedAt + 30 * 60_000 : null;
  const firstAt = first && Number.isFinite(Date.parse(first.at)) ? Date.parse(first.at) : null;
  const elapsed = firstAt !== null && dueAt !== null ? firstAt - attemptedAt : null;
  return { dueAt, firstAt, elapsed: elapsed !== null && elapsed >= 0 ? elapsed : null };
}

export function resolutionSource(c: Pick<ConversationCase, 'timeline'>): string {
  const resolution = c.timeline.findLast(({ event }) => [
    'TMS_WRITE_CONFIRMED', 'TMS_WRITE_RECONCILED_CONFIRMED', 'REATTEMPT_DUPLICATE_PREVENTED',
    'OPT_OUT_ENFORCED', 'CLOSED_POLITELY', 'HANDED_TO_OPS',
  ].includes(event));
  switch (resolution?.event) {
    case 'TMS_WRITE_CONFIRMED': return 'Automated write confirmed by TMS';
    case 'TMS_WRITE_RECONCILED_CONFIRMED': return 'Automated write verified by TMS read-back';
    case 'REATTEMPT_DUPLICATE_PREVENTED': return 'Existing booking verified in TMS';
    case 'OPT_OUT_ENFORCED': return 'Customer opt-out';
    case 'CLOSED_POLITELY': return 'Automated conversation close';
    case 'HANDED_TO_OPS': return 'Automated handoff to operations';
    default: return 'Unknown';
  }
}
