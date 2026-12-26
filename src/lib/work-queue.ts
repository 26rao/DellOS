import { matchesRecoveryStage, type RecoveryStageKey } from './stages';
import type { ConversationCase } from './types';
import { outreachEvidence } from './case-evidence';

export type QueueView = 'active' | 'attention' | 'waiting' | 'history';
export type QueueSort = 'priority' | 'recent' | 'oldest';

export interface QueueFilters {
  view: QueueView;
  sort: QueueSort;
  query: string;
  issue: string;
  language: string;
  brand: string;
  city: string;
  stage: RecoveryStageKey | null;
}

const terminal = new Set(['RESOLVED_REATTEMPT', 'RESOLVED_ADDRESS', 'RESOLVED_PREPAID', 'RESOLVED_RTO', 'OPTED_OUT', 'CLOSED_POLITELY']);
const attention = new Set(['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN']);
const waiting = new Set(['OPEN', 'AWAITING_CUSTOMER', 'AWAITING_CONFIRMATION', 'REMINDER_SENT']);
type QueueCase = Pick<ConversationCase,
  'status' | 'human_takeover' | 'opted_out' | 'messages' | 'attempted_at' | 'attempt_time_recorded' | 'updated_at' | 'created_at'
  | 'reason_code' | 'language' | 'brand' | 'awb' | 'ndr_id' | 'customer_name' | 'address' | 'last_write_outcome' | 'final_delivery_status'>;

export function needsCaseAttention(c: QueueCase): boolean {
  return !c.opted_out && !c.final_delivery_status && (attention.has(c.status) || c.human_takeover || c.last_write_outcome?.status === 'uncertain');
}

export function isCaseHistory(c: QueueCase): boolean {
  return terminal.has(c.status) && !needsCaseAttention(c);
}

export function isCaseWaiting(c: QueueCase): boolean {
  return waiting.has(c.status) && !needsCaseAttention(c);
}

export function awaitingFirstOutreach(c: QueueCase): boolean {
  return !c.opted_out && !isCaseHistory(c) && !c.messages.some((m) => m.role === 'agent' || m.role === 'operator');
}

export function getCaseCities(cases: readonly QueueCase[]) {
  const cities = new Map<string, { key: string; label: string; active: number }>();
  for (const c of cases) {
    const label = c.address?.city?.trim().replace(/\s+/g, ' ');
    if (!label) continue;
    const key = label.toLowerCase();
    const entry = cities.get(key) ?? { key, label, active: 0 };
    if (!isCaseHistory(c)) entry.active++;
    cities.set(key, entry);
  }
  return [...cities.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function getCaseQueue<T extends QueueCase & Pick<ConversationCase, 'tms_action_confirmed'>>(
  cases: readonly T[], filters: QueueFilters, now: number,
): T[] {
  const query = filters.query.trim().toLowerCase();
  const isActive = filters.view !== 'history';
  const priority = (c: T) => {
    if (needsCaseAttention(c)) return 0;
    const { dueAt } = outreachEvidence(c);
    if (awaitingFirstOutreach(c) && dueAt !== null && dueAt <= now) return 1;
    return 2;
  };
  return cases.filter((c) =>
    isCaseHistory(c) === (filters.view === 'history')
    && (filters.view !== 'attention' || needsCaseAttention(c))
    && (filters.view !== 'waiting' || isCaseWaiting(c))
    && (!filters.issue || c.reason_code === filters.issue)
    && (!filters.language || c.language === filters.language)
    && (!filters.brand || c.brand === filters.brand)
    && (!filters.city || c.address?.city?.trim().replace(/\s+/g, ' ').toLowerCase() === filters.city)
    && (!filters.stage || matchesRecoveryStage(c, filters.stage))
    && (!query || `${c.awb} ${c.ndr_id} ${c.customer_name} ${c.brand} ${c.address?.city ?? ''}`.toLowerCase().includes(query)),
  ).sort((a, b) => {
    const group = isActive ? priority(a) - priority(b) : 0;
    if (group) return group;
    if (filters.sort === 'oldest' || (filters.sort === 'priority' && isActive)) {
      return a.created_at.localeCompare(b.created_at) || a.awb.localeCompare(b.awb);
    }
    return b.updated_at.localeCompare(a.updated_at) || a.awb.localeCompare(b.awb);
  });
}
