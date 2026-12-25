import { matchesRecoveryStage, type RecoveryStageKey } from './stages';
import type { ConversationCase } from './types';

export type QueueView = 'active' | 'attention' | 'waiting' | 'history';
export type QueueSort = 'priority' | 'recent' | 'oldest';

export interface QueueFilters {
  view: QueueView;
  sort: QueueSort;
  query: string;
  issue: string;
  language: string;
  brand: string;
  stage: RecoveryStageKey | null;
}

const terminal = new Set(['RESOLVED_REATTEMPT', 'RESOLVED_ADDRESS', 'RESOLVED_PREPAID', 'RESOLVED_RTO', 'OPTED_OUT', 'CLOSED_POLITELY']);
const attention = new Set(['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN']);
const waiting = new Set(['OPEN', 'AWAITING_CUSTOMER', 'AWAITING_CONFIRMATION', 'REMINDER_SENT']);
type QueueCase = Pick<ConversationCase,
  'status' | 'human_takeover' | 'opted_out' | 'messages' | 'sla_due_at' | 'updated_at' | 'created_at'
  | 'reason_code' | 'language' | 'brand' | 'awb' | 'ndr_id' | 'customer_name' | 'address'>;

export function needsCaseAttention(c: QueueCase): boolean {
  return !c.opted_out && (attention.has(c.status) || c.human_takeover);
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

export function getCaseQueue<T extends QueueCase & Pick<ConversationCase, 'tms_action_confirmed'>>(
  cases: readonly T[], filters: QueueFilters, now: number,
): T[] {
  const query = filters.query.trim().toLowerCase();
  const isActive = filters.view !== 'history';
  const priority = (c: T) => {
    if (needsCaseAttention(c)) return 0;
    if (awaitingFirstOutreach(c) && Date.parse(c.sla_due_at) <= now) return 1;
    return 2;
  };
  return cases.filter((c) =>
    isCaseHistory(c) === (filters.view === 'history')
    && (filters.view !== 'attention' || needsCaseAttention(c))
    && (filters.view !== 'waiting' || isCaseWaiting(c))
    && (!filters.issue || c.reason_code === filters.issue)
    && (!filters.language || c.language === filters.language)
    && (!filters.brand || c.brand === filters.brand)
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
