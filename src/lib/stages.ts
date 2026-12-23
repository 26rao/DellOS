import type { ConversationCase } from './types';

export type RecoveryStageKey =
  | 'failed_delivery'
  | 'simulated_outreach'
  | 'customer_replied'
  | 'tms_confirmed'
  | 'needs_attention';

export interface RecoveryStageMeta {
  key: RecoveryStageKey;
  label: string;
  shortLabel: string;
  definition: string;
}

export const RECOVERY_STAGES: RecoveryStageMeta[] = [
  {
    key: 'failed_delivery',
    label: 'Failed delivery',
    shortLabel: 'Failed NDR',
    definition: 'All ingested delivery exception cases.',
  },
  {
    key: 'simulated_outreach',
    label: 'Simulated outreach',
    shortLabel: 'Outreach sent',
    definition: 'At least one simulated outbound agent or operator message (not real WhatsApp delivery).',
  },
  {
    key: 'customer_replied',
    label: 'Customer replied',
    shortLabel: 'Replied',
    definition: 'At least one recorded customer message in the conversation.',
  },
  {
    key: 'tms_confirmed',
    label: 'TMS action confirmed',
    shortLabel: 'TMS confirmed',
    definition: 'TMS confirmed re-attempt, address update, prepaid link, or RTO — NOT final delivery.',
  },
  {
    key: 'needs_attention',
    label: 'Needs attention',
    shortLabel: 'Attention',
    definition: 'Disputes, uncertain writes, brand-blocked actions, ops handoffs, or active human takeover.',
  },
];

const ATTENTION_STATUSES = new Set(['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN']);

type StageCase = Pick<ConversationCase, 'status' | 'human_takeover' | 'tms_action_confirmed' | 'messages' | 'reason_code'>;

export function matchesRecoveryStage(c: StageCase, stage: RecoveryStageKey): boolean {
  switch (stage) {
    case 'failed_delivery':
      return true;
    case 'simulated_outreach':
      return c.messages.some((m) => m.role === 'agent' || m.role === 'operator');
    case 'customer_replied':
      return c.messages.some((m) => m.role === 'customer');
    case 'tms_confirmed':
      return Boolean(c.tms_action_confirmed);
    case 'needs_attention':
      return ATTENTION_STATUSES.has(c.status) || Boolean(c.human_takeover);
  }
}

export function computeRecoveryCounts(cases: StageCase[]): Record<RecoveryStageKey, number> {
  return {
    failed_delivery: cases.length,
    simulated_outreach: cases.filter((c) => matchesRecoveryStage(c, 'simulated_outreach')).length,
    customer_replied: cases.filter((c) => matchesRecoveryStage(c, 'customer_replied')).length,
    tms_confirmed: cases.filter((c) => matchesRecoveryStage(c, 'tms_confirmed')).length,
    needs_attention: cases.filter((c) => matchesRecoveryStage(c, 'needs_attention')).length,
  };
}

export function computeIssueBreakdown(cases: Pick<ConversationCase, 'reason_code'>[]): Array<{ reason: string; count: number; pct: number }> {
  if (cases.length === 0) return [];
  const counts = new Map<string, number>();
  for (const c of cases) {
    counts.set(c.reason_code, (counts.get(c.reason_code) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({
      reason,
      count,
      pct: Math.round((count / cases.length) * 100),
    }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}
