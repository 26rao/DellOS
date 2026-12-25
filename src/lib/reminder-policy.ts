import type { ConversationCase } from './types';

type ReminderCase = Pick<ConversationCase, 'status' | 'opted_out' | 'human_takeover' | 'tms_action_confirmed'
  | 'final_delivery_status' | 'messages' | 'reminder_sent' | 'reminder_due_at' | 'handoff_due_at'>;

export function getReminderAction(c: ReminderCase, now: number):
  | { action: 'sent_reminder' | 'handed_to_ops' }
  | { action: 'skipped'; reason: string; dueAt?: string } {
  if (c.opted_out) return { action: 'skipped', reason: 'opted_out' };
  if (c.tms_action_confirmed || c.final_delivery_status || c.status.startsWith('RESOLVED_')
      || c.status === 'CLOSED_POLITELY' || c.status === 'HANDED_TO_OPS') {
    return { action: 'skipped', reason: `terminal_status_${c.status}` };
  }
  if (c.human_takeover) return { action: 'skipped', reason: 'human_takeover' };
  if (c.messages.some((m) => m.role === 'customer')) return { action: 'skipped', reason: 'customer_replied' };

  const dueAt = c.reminder_sent ? c.handoff_due_at : c.reminder_due_at;
  if (!dueAt || !Number.isFinite(Date.parse(dueAt))) return { action: 'skipped', reason: 'no_reminder_scheduled' };
  if (Date.parse(dueAt) > now) {
    return { action: 'skipped', reason: c.reminder_sent ? 'handoff_not_due' : 'reminder_not_due', dueAt };
  }
  return { action: c.reminder_sent ? 'handed_to_ops' : 'sent_reminder' };
}
