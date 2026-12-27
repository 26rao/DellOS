import type { DeliverySlot, ReasonCode } from './types';

export type ShowcaseResult =
  | { action: 'reattempt'; status: 'REATTEMPT_SCHEDULED'; date: string; slot: DeliverySlot }
  | { action: 'prepaid'; status: 'PREPAID_PENDING' }
  | { action: 'rto'; status: 'RTO_CONFIRMED' };

export type ShowcaseEvent = 'NDR_RECEIVED' | 'OUTREACH_SENT' | 'CUSTOMER_REPLIED' |
  'CONFIRMATION_REQUESTED' | 'CUSTOMER_CONFIRMED_ACTION' | 'TMS_WRITE_CONFIRMED' | 'TMS_WRITE_RECONCILED_CONFIRMED';

export interface ShowcaseCase {
  slug: ShowcaseResult['action'];
  issue: ReasonCode;
  brand: string;
  city: string;
  verifiedAt: string;
  conversation: { role: 'agent' | 'customer'; text: string; at: string }[];
  timeline: { event: ShowcaseEvent; at: string }[];
  result: ShowcaseResult;
}

export const showcaseTitles: Record<ShowcaseCase['slug'], string> = {
  reattempt: 'Delivery slot booked',
  prepaid: 'Prepaid request recorded',
  rto: 'Return to origin confirmed',
};

export const showcaseTimeline: Record<ShowcaseEvent, string> = {
  NDR_RECEIVED: 'Delivery exception imported from mock TMS',
  OUTREACH_SENT: 'Simulated opening message recorded',
  CUSTOMER_REPLIED: 'Synthetic customer reply received',
  CONFIRMATION_REQUESTED: 'Confirmation requested',
  CUSTOMER_CONFIRMED_ACTION: 'Customer confirmed the requested action',
  TMS_WRITE_CONFIRMED: 'Mock TMS write confirmed',
  TMS_WRITE_RECONCILED_CONFIRMED: 'Mock TMS write verified by read-back after an uncertain response',
};
