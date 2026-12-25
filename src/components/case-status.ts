import type { CaseStatus } from '@/lib/types';

export const REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Customer unreachable',
  FUTURE_DELIVERY_REQUESTED: 'Requested later date',
  ADDRESS_ISSUE: 'Address issue',
  COD_NOT_READY: 'Cash not ready',
  CUSTOMER_REFUSED: 'Delivery refused',
};

export const LANG_LABELS: Record<string, string> = {
  en: 'English',
  hinglish: 'Hinglish',
  hi: 'हिन्दी',
  ta: 'தமிழ்',
};

export const ACTION_LABELS: Record<string, string> = {
  reattempt: 'Delivery reattempt',
  address_update: 'Address correction',
  prepaid: 'Prepaid link',
  rto: 'Return to origin',
  opt_out: 'Opt-out',
};

export const STATUS_META: Record<CaseStatus, { label: string; cls: string }> = {
  OPEN: { label: 'Open', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  AWAITING_CUSTOMER: { label: 'Waiting for reply', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  AWAITING_CONFIRMATION: { label: 'Awaiting confirmation', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  REMINDER_SENT: { label: 'Reminder sent (1/1)', cls: 'bg-amber-50 text-amber-900 border-amber-200' },
  RESOLVED_REATTEMPT: { label: 'TMS: Re-attempt set', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  RESOLVED_ADDRESS: { label: 'TMS: Address updated', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  RESOLVED_PREPAID: { label: 'TMS: Prepaid link', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  RESOLVED_RTO: { label: 'TMS: Return confirmed', cls: 'bg-slate-100 text-slate-800 border-slate-300' },
  OPTED_OUT: { label: 'Opted out (STOP)', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  CLOSED_POLITELY: { label: 'Closed politely', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  NEEDS_ATTENTION: { label: 'Needs attention', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  HANDED_TO_OPS: { label: 'Handed to ops', cls: 'bg-rose-100 text-rose-900 border-rose-300' },
  ACTION_UNCERTAIN: { label: 'TMS write uncertain', cls: 'bg-rose-100 text-rose-900 border-rose-300' },
};
