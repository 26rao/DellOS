export type Language = 'en' | 'hinglish' | 'hi' | 'ta';

export type ReasonCode =
  | 'CUSTOMER_NOT_REACHABLE'
  | 'FUTURE_DELIVERY_REQUESTED'
  | 'ADDRESS_ISSUE'
  | 'COD_NOT_READY'
  | 'CUSTOMER_REFUSED';

export type DeliverySlot = 'morning' | 'afternoon' | 'evening';

export type CaseStatus =
  | 'OPEN'
  | 'AWAITING_CUSTOMER'
  | 'AWAITING_CONFIRMATION'
  | 'REMINDER_SENT'
  | 'RESOLVED_REATTEMPT'
  | 'RESOLVED_ADDRESS'
  | 'RESOLVED_PREPAID'
  | 'RESOLVED_RTO'
  | 'OPTED_OUT'
  | 'CLOSED_POLITELY'
  | 'NEEDS_ATTENTION'
  | 'HANDED_TO_OPS'
  | 'ACTION_UNCERTAIN';

export type WriteOutcomeStatus = 'confirmed' | 'failed_definitive' | 'uncertain' | 'skipped_policy';

export interface TmsCustomer {
  name: string;
  phone: string;
  preferred_language?: string | null;
}

export interface TmsAddress {
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
}

export type AddressReview = { revision: string; address: Required<TmsAddress> };

export interface TmsItem {
  sku: string;
  name: string;
  qty: number;
}

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: ReasonCode | string;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at?: string;
  payment_mode?: string;
  cod_amount?: number;
  customer: TmsCustomer;
  address: TmsAddress;
  items?: TmsItem[];
}

export interface TmsShipment {
  awb: string;
  brand: string;
  status: string;
  payment_mode: string;
  cod_amount?: number;
  address: TmsAddress;
  next_attempt?: { date: string; slot: DeliverySlot | string } | null;
  payment_link?: string | null;
  opted_out: boolean;
  timeline?: Array<{ at: string; event: string; detail: string }>;
}

export interface ChatMessage {
  id: string;
  role: 'agent' | 'customer' | 'operator' | 'system';
  text: string;
  at: string;
  language?: Language;
  simulated?: boolean;
  meta?: Record<string, unknown>;
}

export interface TimelineEvent {
  id: string;
  at: string;
  source: 'tms' | 'agent' | 'operator' | 'customer' | 'system' | 'safety';
  event: string;
  detail: string;
  status?: 'ok' | 'warn' | 'error' | 'info';
  meta?: Record<string, unknown>;
}

export interface PendingAction {
  type: 'reattempt' | 'address_update' | 'prepaid' | 'rto';
  payload: {
    date?: string;
    slot?: DeliverySlot;
    note?: string;
    line1?: string;
    landmark?: string;
    city?: string;
    pincode?: string;
    reason?: string;
  };
  idempotency_key: string;
  address_review_id?: string;
  summary_text?: string;
}

export interface BrandConfig {
  brand: string;
  tone: 'friendly' | 'formal' | 'concise';
  allowed_actions: Array<'reattempt' | 'address_update' | 'prepaid' | 'rto'>;
  languages: Language[];
  updated_at?: string;
}

export interface ConversationCase {
  conversation_id: string;
  demo_session_id?: string;
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  attempt_time_recorded?: boolean;
  payment_mode: string;
  cod_amount: number;
  customer_name: string;
  customer_phone_masked: string;
  customer_phone_raw?: string; // stored only in local app state; NEVER sent to LLM or logs
  address: TmsAddress;
  items: TmsItem[];
  language: Language;
  status: CaseStatus;
  opted_out: boolean;
  human_takeover: boolean;
  takeover_by?: string | null;
  takeover_at?: string | null;
  reminder_sent: boolean;
  reminder_sent_at?: string | null;
  reminder_due_at?: string | null;
  handoff_due_at?: string | null;
  handoff_summary?: string | null;
  next_recommended_action?: string | null;
  sla_due_at: string;
  pending_action: PendingAction | null;
  draft_reattempt_date?: string | null;
  draft_address: Partial<{ line1: string; landmark: string; city: string; pincode: string }> | null;
  protected_address_data?: string;
  address_data_unreadable?: boolean;
  last_write_outcome?: {
    action: string;
    status: WriteOutcomeStatus;
    idempotency_key: string;
    reconciled?: boolean;
    error?: string;
    attempts?: number;
    at: string;
  } | null;
  tms_status?: string;
  tms_next_attempt?: { date: string; slot: string } | null;
  tms_payment_link?: string | null;
  tms_action_confirmed: boolean;
  final_delivery_status?: 'DELIVERED' | 'RTO' | null;
  llm_calls: number;
  llm_tokens_in: number;
  llm_tokens_out: number;
  estimated_cost_inr: number;
  off_topic_count: number;
  unclear_count: number;
  resolved_at?: string | null;
  created_at: string;
  updated_at: string;
  messages: ChatMessage[];
  timeline: TimelineEvent[];
  // Per-conversation TMS key reference stored hashed/encrypted or ephemeral for eval session
  eval_tms_api_key_ref?: string | null;
  source: 'eval' | 'poll' | 'webhook' | 'demo';
  sandbox_example?: boolean;
}

export interface OpsMetrics {
  total_cases: number;
  contacted_count: number;
  contacted_pct: number | null;
  resolved_count: number;
  resolved_pct: number | null;
  tms_confirmed_count: number;
  tms_confirmed_breakdown: {
    reattempt: number;
    address_update: number;
    prepaid: number;
    rto: number;
  };
  rescued_count: number | null;
  rescued_pct: number | null;
  rto_final_count: number | null;
  rto_rate_pct: number | null;
  delivery_data_available: boolean;
  delivery_data_note: string;
  opted_out_count: number;
  needs_attention_count: number;
  action_uncertain_count: number;
  human_takeover_count: number;
  handed_to_ops_count: number;
  median_time_to_resolve_minutes: number | null;
  avg_time_to_resolve_minutes: number | null;
  total_estimated_cost_inr: number;
  cost_per_tms_resolved_inr: number | null;
  cost_per_rescued_inr: number | null;
  cost_assumptions: {
    whatsapp_msg_inr: number;
    infra_per_case_inr: number;
    llm_mode: string;
  };
  by_reason: Record<string, number>;
  by_language: Record<string, number>;
  definitions: Record<string, string>;
}
