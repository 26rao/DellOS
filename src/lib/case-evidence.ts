import type { ConversationCase } from './types';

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
