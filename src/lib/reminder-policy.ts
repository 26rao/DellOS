import type { ConversationCase } from './types';

type ReminderCase = Pick<ConversationCase, 'status' | 'opted_out' | 'human_takeover' | 'tms_action_confirmed'
  | 'final_delivery_status' | 'messages' | 'reminder_sent' | 'reminder_due_at' | 'handoff_due_at' | 'sandbox_example'>;

export type ReminderAction =
  | { action: 'sent_reminder' }
  | { action: 'handed_to_ops' }
  | { action: 'skipped'; reason: string; dueAt?: string };

export function getReminderAction(c: ReminderCase, now: number): ReminderAction {
  if (c.opted_out) return { action: 'skipped', reason: 'opted_out' };
  if (c.tms_action_confirmed || c.final_delivery_status || c.status.startsWith('RESOLVED_')
      || c.status === 'CLOSED_POLITELY' || c.status === 'HANDED_TO_OPS') {
    return { action: 'skipped', reason: `terminal_status_${c.status}` };
  }
  if (c.human_takeover) return { action: 'skipped', reason: 'human_takeover' };
  if (c.sandbox_example) return { action: 'skipped', reason: 'sandbox_example' };
  if (c.messages.some((m) => m.role === 'customer')) return { action: 'skipped', reason: 'customer_replied' };

  const dueAt = c.reminder_sent ? c.handoff_due_at : c.reminder_due_at;
  if (!dueAt || !Number.isFinite(Date.parse(dueAt))) return { action: 'skipped', reason: 'no_reminder_scheduled' };
  if (Date.parse(dueAt) > now) {
    return { action: 'skipped', reason: c.reminder_sent ? 'handoff_not_due' : 'reminder_not_due', dueAt };
  }
  return { action: c.reminder_sent ? 'handed_to_ops' : 'sent_reminder' };
}

const deadlineFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
});

export function describeReminder(action: ReminderAction, now: number): string {
  if (action.action === 'sent_reminder') return 'Ready to send the single reminder.';
  if (action.action === 'handed_to_ops') return 'One reminder sent. Ready to hand off to ops.';
  if (action.reason === 'sandbox_example') return 'Isolated demo case. Automated reminders and handoffs are disabled.';
  if (action.reason === 'terminal_status_HANDED_TO_OPS') return 'This case was handed to ops.';
  if (action.reason.startsWith('terminal_status_')) return 'This case is closed. Reminders have ended.';
  if (action.reason === 'opted_out') return 'Customer opted out. Reminders are blocked.';
  if (action.reason === 'human_takeover') return 'Reminders are paused during human takeover.';
  if (action.reason === 'customer_replied') return 'Customer replied. Follow-up timers were cancelled.';
  const deadline = Date.parse(action.dueAt ?? '');
  if (!Number.isFinite(deadline)) return 'No automated follow-up is scheduled.';
  const seconds = Math.max(1, Math.ceil((deadline - now) / 1000));
  const minutes = Math.floor(seconds / 60);
  const countdown = minutes >= 60
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
  const timestamp = deadlineFormatter.format(deadline);
  const actionLabel = action.reason === 'handoff_not_due' ? 'Reminder sent. Handoff in' : 'Send reminder available in';
  return `${actionLabel} ${countdown} (${timestamp} IST).`;
}
