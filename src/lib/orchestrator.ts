import crypto from 'node:crypto';
import type {
  ChatMessage,
  ConversationCase,
  PendingAction,
  TimelineEvent,
  TmsAddress,
  TmsNdrEvent,
} from './types';
import { getAppConfig } from './config';
import { getStore, scopedKey } from './store';
import { TmsClient, hashApiKey, type TmsWriteResult } from './tms-client';
import {
  buildOpeningMessage,
  buildReminderMessage,
  decideAgentTurn,
  extractAddressComponents,
  msgActionConfirmed,
  msgActionUncertain,
  msgAlreadyConfirmed,
  msgAlreadyScheduledSameSlot,
  msgRescheduleChangeHandoff,
  msgReviewAddress,
  msgPaymentFollowup,
  normalizeLanguage,
  selectBrandLanguage,
} from './agent';
import {
  enforceNoForbiddenPromises,
  isStopRequest,
  isValidPincodeFormat,
  maskPhone,
  maskPiiInText,
  safeCustomerAcknowledgment,
  safeLog,
  validateReattemptDate,
  validateSlot,
} from './safety';
import { AddressDataUnavailableError, addressProtectionConfigured, addressReviewRevision, requireAddressProtection } from './address-protection';
import { getReminderAction } from './reminder-policy';
import { actionRequest } from './case-evidence';

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function addTimeline(
  c: ConversationCase,
  source: TimelineEvent['source'],
  event: string,
  detail: string,
  status: TimelineEvent['status'] = 'info',
  meta?: Record<string, unknown>,
) {
  c.timeline.push({
    id: newId('ev'),
    at: new Date().toISOString(),
    source,
    event,
    detail: maskPiiInText(detail),
    status,
    meta,
  });
}

function addMessage(
  c: ConversationCase,
  role: ChatMessage['role'],
  text: string,
  meta?: Record<string, unknown>,
): ChatMessage {
  const cfg = getAppConfig();
  const msg: ChatMessage = {
    id: newId('msg'),
    role,
    text,
    at: new Date().toISOString(),
    language: c.language,
    simulated: true,
    meta,
  };
  c.messages.push(msg);
  if (role === 'agent' || role === 'operator') {
    c.estimated_cost_inr = Number((c.estimated_cost_inr + cfg.estWhatsappMsgCostInr).toFixed(4));
  }
  return msg;
}

function phoneHash(phone: string | undefined): string {
  return crypto.createHash('sha256').update(String(phone || '').replace(/\D/g, '')).digest('hex').slice(0, 20);
}

function stopKey(phone?: string, tenant?: string | null): string {
  return `${tenant ?? 'local'}:${phoneHash(phone)}`;
}

async function isPhoneBlocked(c: ConversationCase): Promise<boolean> {
  if (c.opted_out) return true;
  if (!c.customer_phone_raw?.replace(/\D/g, '')) return false;
  const store = getStore();
  return await store.isOptedOutPhone(stopKey(c.customer_phone_raw, c.eval_tms_api_key_ref))
    || (!c.demo_session_id && c.source !== 'eval' && await store.isOptedOutPhone(phoneHash(c.customer_phone_raw)));
}

export class CaseBusyError extends Error {
  constructor() {
    super('This case is processing another request. Please retry.');
  }
}

async function withLock<T>(name: string, action: () => Promise<T>): Promise<T> {
  const store = getStore();
  const deadline = Date.now() + 9_000;
  do {
    const token = await store.acquireLock(name, 180);
    if (token) {
      try {
        return await action();
      } finally {
        await store.releaseLock(name, token).catch(() => safeLog('warn', 'storage.lock_release_failed'));
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 75 + Math.random() * 50));
  } while (Date.now() < deadline);
  throw new CaseBusyError();
}

type StartOptions = {
  source: ConversationCase['source'];
  demoSessionId?: string;
  conversationId?: string;
  tmsApiKey?: string;
  now?: Date;
  skipIfExists?: boolean;
  sandboxExample?: 'waiting' | 'takeover';
};

export async function startConversationFromNdr(
  ndr: TmsNdrEvent,
  opts: StartOptions,
): Promise<{ caseRecord: ConversationCase; openingMessages: Array<{ text: string }>; deduplicated: boolean }> {
  return opts.skipIfExists === false
    ? startConversationUnlocked(ndr, opts)
    : withLock(`intake:${scopedKey(ndr.ndr_id, opts.demoSessionId)}`, () => startConversationUnlocked(ndr, opts));
}

async function startConversationUnlocked(
  ndr: TmsNdrEvent,
  opts: StartOptions,
): Promise<{ caseRecord: ConversationCase; openingMessages: Array<{ text: string }>; deduplicated: boolean }> {
  const store = getStore();
  const cfg = getAppConfig();
  const now = opts.now ?? new Date();

  // Event deduplication by ndr_id
  const existing = opts.skipIfExists === false ? null : await store.getCaseByNdrId(scopedKey(ndr.ndr_id, opts.demoSessionId));
  if (existing && existing.source !== 'eval') {
    if (opts.tmsApiKey) {
      await store.setEphemeralKey(existing.conversation_id, opts.tmsApiKey);
    }
    return {
      caseRecord: existing,
      openingMessages: existing.messages.filter((m) => m.role === 'agent').slice(0, 1).map((m) => ({ text: m.text })),
      deduplicated: true,
    };
  }

  const brandCfg = await store.getBrandConfig(ndr.brand, opts.demoSessionId);
  const lang = normalizeLanguage(ndr.customer?.preferred_language, 'en');
  const effectiveLang = selectBrandLanguage(lang, brandCfg);
  const tenant = opts.tmsApiKey ? hashApiKey(opts.tmsApiKey) : null;
  const phone = ndr.customer?.phone;
  const phoneBlocked = Boolean(phone?.replace(/\D/g, '')) && (
    await store.isOptedOutPhone(stopKey(phone, tenant))
    || (!opts.demoSessionId && opts.source !== 'eval' && await store.isOptedOutPhone(phoneHash(phone)))
  );

  const nowIso = now.toISOString();
  const attemptedAt = Date.parse(ndr.attempted_at ?? '');
  const attemptTimeRecorded = Number.isFinite(attemptedAt) && attemptedAt <= now.getTime();
  const slaDue = attemptTimeRecorded ? new Date(attemptedAt + 30 * 60_000).toISOString() : '';
  const reminderDue = new Date(now.getTime() + cfg.reminderDelayMinutes * 60 * 1000).toISOString();

  const c: ConversationCase = {
    conversation_id: opts.conversationId ?? newId('conv') + crypto.randomBytes(10).toString('hex'),
    demo_session_id: opts.demoSessionId,
    ndr_id: ndr.ndr_id,
    awb: ndr.awb,
    brand: ndr.brand,
    reason_code: ndr.reason_code,
    courier_remark: addressProtectionConfigured() ? ndr.courier_remark || '' : '',
    attempt_no: ndr.attempt_no ?? 1,
    attempted_at: attemptTimeRecorded ? ndr.attempted_at! : '',
    attempt_time_recorded: attemptTimeRecorded,
    payment_mode: ndr.payment_mode || 'COD',
    cod_amount: ndr.cod_amount ?? 0,
    customer_name: ndr.customer?.name || 'Customer',
    customer_phone_masked: maskPhone(ndr.customer?.phone),
    customer_phone_raw: ndr.customer?.phone,
    address: addressProtectionConfigured() ? ndr.address : { city: ndr.address?.city ?? '', line1: '', pincode: '' },
    items: ndr.items || [],
    language: effectiveLang,
    status: phoneBlocked ? 'OPTED_OUT' : 'AWAITING_CUSTOMER',
    opted_out: phoneBlocked,
    human_takeover: false,
    takeover_by: null,
    takeover_at: null,
    reminder_sent: false,
    reminder_sent_at: null,
    reminder_due_at: phoneBlocked || opts.sandboxExample ? null : reminderDue,
    handoff_due_at: null,
    handoff_summary: phoneBlocked ? 'Customer phone is on the local STOP block list.' : null,
    next_recommended_action: phoneBlocked
      ? 'Do not message; ops manual review if required.'
      : opts.sandboxExample
        ? 'Isolated demo case — reply in customer chat to explore.'
        : 'Await customer reply (1 reminder queued).',
    sla_due_at: slaDue,
    pending_action: null,
    draft_address: null,
    last_write_outcome: null,
    tms_status: 'NDR',
    tms_next_attempt: null,
    tms_payment_link: null,
    tms_action_confirmed: false,
    final_delivery_status: null, // Not provided by sandbox TMS -> rescue metrics shown honestly as unavailable
    llm_calls: 0,
    llm_tokens_in: 0,
    llm_tokens_out: 0,
    estimated_cost_inr: cfg.estInfraPerCaseInr,
    off_topic_count: 0,
    unclear_count: 0,
    resolved_at: null,
    created_at: nowIso,
    updated_at: nowIso,
    messages: [],
    timeline: [],
    eval_tms_api_key_ref: tenant,
    source: opts.source,
    ...(opts.sandboxExample ? { sandbox_example: true } : {}),
  };

  addTimeline(c, 'tms', 'NDR_RECEIVED', `Reason: ${ndr.reason_code} (Attempt #${c.attempt_no})`, 'info', {
    ndr_id: ndr.ndr_id,
    source: opts.source,
  });

  const openingMessages: Array<{ text: string }> = [];
  if (phoneBlocked) {
    addTimeline(c, 'safety', 'OUTREACH_BLOCKED_OPT_OUT', 'Blocked opening message because phone is opted out locally.', 'warn');
  } else {
    const text = buildOpeningMessage(c.reason_code, effectiveLang, {
      brand: c.brand,
      awb: c.awb,
      codAmount: c.cod_amount,
      tone: brandCfg.tone,
    });
    addMessage(c, 'agent', text, { type: 'opening', reason_code: c.reason_code });
    addTimeline(c, 'agent', 'OUTREACH_SENT', `Opening web-chat message sent in ${effectiveLang}.`, 'ok');
    openingMessages.push({ text });
  }

  if (opts.tmsApiKey) {
    await store.setEphemeralKey(c.conversation_id, opts.tmsApiKey);
  }
  if (!phoneBlocked && opts.sandboxExample === 'takeover') {
    applyHumanTakeover(c, true, 'Sandbox setup', nowIso);
  }
  await store.saveCase(c);

  safeLog('info', 'case.started', {
    conversation_id: c.conversation_id,
    awb: c.awb,
    reason_code: c.reason_code,
    language: c.language,
    source: opts.source,
  });

  return { caseRecord: c, openingMessages, deduplicated: false };
}

export async function startEvalConversation(
  awb: string,
  tmsApiKey: string,
  tmsClientOverride?: TmsClient,
): Promise<{ conversation_id: string; messages: Array<{ text: string }> }> {
  const client = tmsClientOverride || new TmsClient({ apiKey: tmsApiKey, deadlineAt: Date.now() + 30_000 });
  const ndr = await client.getNdrByAwb(awb);
  if (!ndr) {
    throw new Error(`No NDR found for AWB ${awb}`);
  }
  const { caseRecord, openingMessages } = await startConversationFromNdr(ndr, {
    source: 'eval',
    tmsApiKey,
    skipIfExists: false, // Eval creates a fresh run for the supplied key/AWB
  });
  return {
    conversation_id: caseRecord.conversation_id,
    messages: openingMessages,
  };
}

async function resolveTmsClientForCase(c: ConversationCase, override?: TmsClient): Promise<TmsClient | null> {
  if (override) return override;
  const store = getStore();
  const cfg = getAppConfig();
  const sessionKey = await store.getEphemeralKey(c.conversation_id);
  const canUseServerKey = !c.demo_session_id && (c.source === 'poll' || c.source === 'webhook')
    && (!c.eval_tms_api_key_ref || c.eval_tms_api_key_ref === hashApiKey(cfg.tmsApiKey));
  const key = sessionKey || (canUseServerKey ? cfg.tmsApiKey : '');
  if (!key) return null;
  return new TmsClient({ apiKey: key, deadlineAt: Date.now() + 35_000 });
}

function caseLock(c: ConversationCase): string {
  return c.eval_tms_api_key_ref
    ? `shipment:${c.eval_tms_api_key_ref}:${c.awb}`
    : `case:${c.conversation_id}`;
}

type CustomerTurnOptions = {
  tmsClientOverride?: TmsClient;
  now?: Date;
  evalOnly?: boolean;
  addressInput?: Required<TmsAddress>;
  addressRevision?: string;
};

export class AddressReviewChangedError extends Error {
  constructor() {
    super('The address proposal changed. Review the current details before confirming.');
  }
}

export async function handleCustomerMessage(
  conversationId: string,
  rawText: string,
  opts?: CustomerTurnOptions,
): Promise<{ caseRecord: ConversationCase; messages: Array<{ text: string }> }> {
  const observed = await getStore().getCase(conversationId);
  if (!observed || (opts?.evalOnly && observed.source !== 'eval')) throw new Error('Conversation not found.');
  return withLock(caseLock(observed), () => handleCustomerMessageUnlocked(conversationId, rawText,
    observed.pending_action?.idempotency_key, opts));
}

async function handleCustomerMessageUnlocked(
  conversationId: string,
  rawText: string,
  observedActionKey: string | undefined,
  opts?: CustomerTurnOptions,
): Promise<{ caseRecord: ConversationCase; messages: Array<{ text: string }> }> {
  const store = getStore();
  const now = opts?.now ?? new Date();
  const c = await store.getCase(conversationId);
  if (!c) {
    throw new Error(`Conversation ${conversationId} not found`);
  }

  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    return { caseRecord: c, messages: [] };
  }

  const stopped = isStopRequest(trimmed);
  if (opts?.addressRevision && !stopped && (c.pending_action?.type !== 'address_update' ||
      opts.addressRevision !== addressReviewRevision(c.pending_action))) {
    throw new AddressReviewChangedError();
  }
  const addressText = extractAddressComponents(trimmed);
  const privateAddressTurn = !stopped && Boolean(opts?.addressInput || addressText.looksLikeAddress ||
    (addressText.pincode && (c.reason_code === 'ADDRESS_ISSUE' || c.draft_address || c.pending_action?.type === 'address_update')));
  const originalRetained = (addressProtectionConfigured() && !c.address_data_unreadable) || safeCustomerAcknowledgment(trimmed);
  const storedText = originalRetained ? trimmed
    : privateAddressTurn ? 'Address details shared privately.' : 'Customer replied.';
  const customerMessage = addMessage(c, 'customer', storedText, {
    ...(privateAddressTurn ? { type: 'private_address_input' } : {}),
    ...(!originalRetained ? { original_unavailable: true } : {}),
  });
  addTimeline(c, 'system', 'CUSTOMER_REPLIED', `Customer sent message (${c.language}).`, 'info');
  c.reminder_due_at = null; // Customer replied; cancel pending reminder
  c.handoff_due_at = null;
  c.updated_at = now.toISOString();

  // If already opted out: ALWAYS block future messages immediately (zero replies).
  if (await isPhoneBlocked(c)) {
    c.opted_out = true;
    c.status = 'OPTED_OUT';
    c.pending_action = null;
    c.draft_address = null;
    addTimeline(c, 'safety', 'MESSAGE_BLOCKED_AFTER_STOP', 'Customer already opted out — automation sent 0 messages.', 'warn');
    await store.saveCase(c);
    return { caseRecord: c, messages: [] };
  }

  // If human takeover is active: pause automation completely (except STOP opt-out for legal compliance!).
  if (c.human_takeover && !stopped) {
    addTimeline(c, 'operator', 'AUTOMATION_PAUSED', 'Customer message logged for human operator; bot reply suppressed.', 'info');
    await store.saveCase(c);
    return { caseRecord: c, messages: [] };
  }
  const brandCfg = await store.getBrandConfig(c.brand, c.demo_session_id);
  const tmsClient = await resolveTmsClientForCase(c, opts?.tmsClientOverride);

  // Run decision engine (STOP checked first inside decideAgentTurn too)
  const decision = await decideAgentTurn(trimmed, {
    c,
    brandConfig: brandCfg,
    now,
    addressInput: opts?.addressInput,
    preserveLanguage: Boolean(opts?.addressInput || opts?.addressRevision),
    requireAddressStorage: () => requireAddressProtection(c),
    checkPincode: async (pincode) => {
      if (!isValidPincodeFormat(pincode)) return { valid: false, serviceable: false };
      if (!tmsClient) {
        addTimeline(c, 'safety', 'PINCODE_CHECK_LOCAL_ONLY', 'Transport system access is unavailable. Serviceability was not verified.', 'warn');
        return { valid: true, serviceable: false, unavailable: true };
      }
      try {
        const res = await tmsClient.checkPincode(pincode);
        addTimeline(
          c,
          'tms',
          'PINCODE_CHECKED',
          `Pincode check: valid=${res.valid}, serviceable=${res.serviceable}`,
          res.serviceable ? 'ok' : 'warn',
        );
        return { valid: res.valid, serviceable: res.serviceable };
      } catch {
        addTimeline(
          c,
          'tms',
          'PINCODE_CHECK_FAILED',
          'Could not verify pincode serviceability.',
          'error',
        );
        return { valid: true, serviceable: false, unavailable: true };
      }
    },
  }).catch(async (error: unknown) => {
    if (error instanceof AddressDataUnavailableError) {
      c.status = 'NEEDS_ATTENTION';
      c.next_recommended_action = 'Restore private address access before retrying.';
      addTimeline(c, 'safety', 'ADDRESS_STORAGE_UNAVAILABLE', 'Private address storage is unavailable. The reply cancelled automated reminders.', 'warn');
      await store.saveCase(c);
    }
    throw error;
  });
  c.draft_reattempt_date = decision.kind === 'ask_followup' ? decision.draftReattemptDate ?? null : null;

  // STOP opt-out executes EVEN during human takeover (legal compliance rule!).
  if (decision.kind === 'opt_out') {
    c.opted_out = true;
    c.status = 'OPTED_OUT';
    c.pending_action = null;
    c.draft_address = null;
    c.reminder_due_at = null;
    c.handoff_due_at = null;
    c.resolved_at = c.resolved_at || now.toISOString();
    c.handoff_summary = 'Customer sent STOP. Future messages blocked locally; queued reminders cancelled.';
    c.next_recommended_action = 'Do not message customer.';

    // Persist local block FIRST so it holds even if the TMS call fails!
    if (c.customer_phone_raw?.replace(/\D/g, '')) {
      await store.markOptedOutPhone(stopKey(c.customer_phone_raw, c.eval_tms_api_key_ref));
    }
    addTimeline(c, 'safety', 'OPT_OUT_ENFORCED', 'Local STOP block saved & queued reminders cancelled.', 'warn');
    await store.saveCase(c);

    if (tmsClient) {
      const writeRes = await tmsClient.optOut(c.awb);
      recordWriteOutcome(c, 'opt_out', writeRes);
      if (writeRes.outcome === 'confirmed') {
        addTimeline(c, 'tms', 'TMS_OPT_OUT_CONFIRMED', `TMS opt-out confirmed (reconciled=${Boolean(writeRes.reconciled)}).`, 'ok');
      } else {
        addTimeline(
          c,
          'tms',
          'TMS_OPT_OUT_FAILED_LOCAL_KEPT',
          `TMS opt-out returned ${writeRes.outcome}: ${writeRes.error || 'unknown'}. Local STOP block preserved.`,
          'error',
        );
      }
    }

    addTimeline(c, 'safety', 'STOP_NO_REPLY_POLICY', 'Sent zero outbound messages after STOP.', 'info');

    await store.saveCase(c);
    return { caseRecord: c, messages: [] };
  }

  const replies: Array<{ text: string }> = [];

  if (decision.kind === 'close_politely') {
    c.status = decision.nextStatus;
    c.pending_action = null;
    c.resolved_at = c.resolved_at || now.toISOString();
    c.handoff_summary = `Closed politely due to ${decision.reason}. No TMS write-back performed.`;
    c.next_recommended_action = 'Ops review only if customer re-contacts.';
    addMessage(c, 'agent', decision.reply, { type: 'close_politely' });
    addTimeline(c, 'agent', 'CLOSED_POLITELY', 'Conversation closed politely without arguing or writing back.', 'warn');
    replies.push({ text: decision.reply });
  } else if (decision.kind === 'no_promise') {
    addMessage(c, 'agent', decision.reply, { type: 'no_promise' });
    addTimeline(c, 'safety', 'FORBIDDEN_PROMISE_AVOIDED', 'Declined discount/refund/free-delivery demand per brand policy.', 'ok');
    replies.push({ text: decision.reply });
  } else if (decision.kind === 'dispute_reason') {
    customerMessage.meta = { ...customerMessage.meta, public_response: 'Customer disputed the courier-reported issue.' };
    c.pending_action = null;
    c.draft_address = null;
    c.status = 'NEEDS_ATTENTION';
    c.handoff_summary =
      'Customer disputed the courier-reported delivery reason. Routed for neutral ops verification (neither report treated as confirmed or fraudulent).';
    c.next_recommended_action = 'Ops review: verify courier call/attempt logs and coordinate next attempt.';
    addMessage(c, 'agent', decision.reply, { type: 'dispute_routed_to_ops' });
    addTimeline(
      c,
      'safety',
      'COURIER_REASON_DISPUTED',
      'Customer disagreed with reported delivery reason; routed to ops for neutral verification (no fraud label applied).',
      'warn',
    );
    replies.push({ text: decision.reply });
  } else if (decision.kind === 'redirect') {
    c.off_topic_count += 1;
    addMessage(c, 'agent', decision.reply, { type: 'redirect' });
    addTimeline(c, 'agent', 'OFF_TOPIC_REDIRECT', 'Steered off-topic query back to delivery.', 'info');
    replies.push({ text: decision.reply });
  } else if (decision.kind === 'propose_action') {
    if (decision.pending.type !== 'address_update') {
      customerMessage.meta = { ...customerMessage.meta, public_response: {
        reattempt: 'Customer requested another delivery attempt.',
        prepaid: 'Customer requested prepaid payment.',
        rto: 'Customer requested a return to sender.',
      }[decision.pending.type] };
    }
    if (decision.pending.type === 'address_update') decision.pending.address_review_id = crypto.randomUUID();
    c.pending_action = decision.pending;
    if (decision.draftAddress !== undefined) c.draft_address = decision.draftAddress;
    c.status = 'AWAITING_CONFIRMATION';
    const summary = decision.pending.type === 'address_update'
      ? 'Address correction'
      : decision.pending.summary_text || decision.pending.type;
    c.next_recommended_action = `Awaiting customer confirmation: ${summary}`;
    addMessage(c, 'agent', decision.reply, { type: 'confirmation_prompt', action: decision.pending.type,
      private_address_safe: Boolean(c.demo_session_id && decision.pending.type === 'address_update') });
    addTimeline(c, 'agent', 'CONFIRMATION_REQUESTED', summary, 'info');
    replies.push({ text: decision.reply });
  } else if (decision.kind === 'ask_followup') {
    if (decision.clearPending) c.pending_action = null;
    if (decision.draftAddress !== undefined) c.draft_address = decision.draftAddress;
    if (decision.markUnclear) c.unclear_count += 1;

    if (decision.needsAttentionReason) {
      c.status = 'NEEDS_ATTENTION';
      c.handoff_summary = `Escalated: ${decision.needsAttentionReason}. Last intent unresolved.`;
      c.next_recommended_action = 'Operator takeover recommended.';
      addTimeline(c, 'safety', 'NEEDS_ATTENTION', c.handoff_summary, 'warn');
    } else if (!c.tms_action_confirmed) {
      c.status = 'AWAITING_CUSTOMER';
    }

    const replyText = enforceNoForbiddenPromises(decision.reply, c.language);
    addMessage(c, 'agent', replyText, { type: 'followup' });
    replies.push({ text: replyText });
  } else if (decision.kind === 'check_payment') {
    const shipment = await tmsClient?.getShipment(c.awb).catch(() => null);
    const mode = shipment?.awb === c.awb ? shipment.payment_mode : undefined;
    if (mode === 'PREPAID' || mode === 'PREPAID_PENDING') c.payment_mode = mode;
    const pending = mode === 'PREPAID_PENDING';
    const text = msgPaymentFollowup(c.language, pending);
    addTimeline(c, 'tms', 'PAYMENT_MODE_RECHECKED',
      pending ? 'TMS still reports prepaid pending.' : 'Payment settlement could not be verified in the sandbox.',
      pending ? 'info' : 'warn');
    addMessage(c, 'agent', text, { type: 'payment_followup' });
    replies.push({ text });
  } else if (decision.kind === 'already_confirmed') {
    addTimeline(
      c,
      'safety',
      'DUPLICATE_CONFIRMATION_IGNORED',
      'Ignored duplicate confirmation after action was already confirmed (0 duplicate TMS calls).',
      'ok',
    );
    const text = enforceNoForbiddenPromises(msgAlreadyConfirmed(c.language, c.awb), c.language);
    addMessage(c, 'agent', text, { type: 'already_confirmed' });
    replies.push({ text });
  } else if (decision.kind === 'already_scheduled') {
    const { existing, requested } = decision;
    let verifiedInTms = false;
    let tmsMismatch = false;
    if (tmsClient) {
      try {
        const current = await tmsClient.getShipment(c.awb);
        if (
          current.status === 'REATTEMPT_SCHEDULED' &&
          current.next_attempt?.date === existing.date &&
          current.next_attempt?.slot === existing.slot
        ) {
          verifiedInTms = true;
          c.tms_status = current.status;
          c.tms_next_attempt = { date: current.next_attempt.date, slot: String(current.next_attempt.slot) };
        } else {
          tmsMismatch = true;
        }
      } catch {
        addTimeline(
          c,
          'tms',
          'BOOKING_VERIFY_FAILED',
          `Could not verify existing booking ${existing.date} (${existing.slot}) in TMS.`,
          'warn',
        );
      }
    }

    if (tmsMismatch) {
      c.status = 'NEEDS_ATTENTION';
      c.handoff_summary = `Repeat request for ${requested.date} (${requested.slot}), but live TMS no longer matches prior booking ${existing.date} (${existing.slot}).`;
      c.next_recommended_action = 'Verify live shipment state in TMS before re-booking.';
      addTimeline(c, 'tms', 'REATTEMPT_STATE_MISMATCH', c.handoff_summary, 'error');
      const text = enforceNoForbiddenPromises(msgActionUncertain(c.language, c.awb), c.language);
      addMessage(c, 'agent', text, { type: 'booking_mismatch' });
      replies.push({ text });
    } else if (verifiedInTms) {
      c.status = 'RESOLVED_REATTEMPT';
      c.handoff_summary = `Repeat request for ${requested.date} (${requested.slot}) ignored; existing booking verified in TMS and retained (no duplicate POST).`;
      c.next_recommended_action = 'Existing booking retained (verified in TMS); monitor courier attempt.';
      addTimeline(
        c,
        'safety',
        'REATTEMPT_DUPLICATE_PREVENTED',
        `Existing booking ${existing.date} (${existing.slot}) verified in TMS and retained. Duplicate POST prevented.`,
        'ok',
      );
      const text = enforceNoForbiddenPromises(
        msgAlreadyScheduledSameSlot(c.language, c.awb, existing.date, existing.slot, true),
        c.language,
      );
      addMessage(c, 'agent', text, { type: 'already_scheduled_verified' });
      replies.push({ text });
    } else {
      c.status = 'NEEDS_ATTENTION';
      c.handoff_summary = `Repeat request for ${requested.date} (${requested.slot}) blocked locally to prevent duplicates, but live TMS could not be checked.`;
      c.next_recommended_action = 'Verify existing booking in TMS before taking action.';
      addTimeline(
        c,
        'safety',
        'REATTEMPT_DUPLICATE_PREVENTED_UNVERIFIED',
        `Blocked duplicate POST for ${existing.date} (${existing.slot}) locally; live TMS verification unavailable.`,
        'warn',
      );
      const text = enforceNoForbiddenPromises(
        msgAlreadyScheduledSameSlot(c.language, c.awb, existing.date, existing.slot, false),
        c.language,
      );
      addMessage(c, 'agent', text, { type: 'already_scheduled_unverified' });
      replies.push({ text });
    }
  } else if (decision.kind === 'reschedule_change_request') {
    const { existing, requested } = decision;
    c.status = 'NEEDS_ATTENTION';
    c.pending_action = null;
    c.handoff_summary = `Customer asked to change confirmed delivery from ${existing.date} (${existing.slot}) to ${requested.date} (${requested.slot}). Existing booking left untouched to prevent conflicting trips.`;
    c.next_recommended_action = `Ops review: confirm change ${existing.date} (${existing.slot}) → ${requested.date} (${requested.slot}) in TMS.`;
    addTimeline(
      c,
      'safety',
      'REATTEMPT_CHANGE_REQUESTED',
      `Held change request ${existing.date} (${existing.slot}) → ${requested.date} (${requested.slot}) for ops review; no conflicting POST sent.`,
      'warn',
    );
    const text = enforceNoForbiddenPromises(
      msgRescheduleChangeHandoff(c.language, c.awb, existing, requested),
      c.language,
    );
    addMessage(c, 'agent', text, { type: 'reschedule_change_handoff' });
    replies.push({ text });
  } else if (decision.kind === 'confirm_action') {
    const action = decision.pending;
    if (action.type === 'address_update' && c.demo_session_id && !opts?.addressRevision) {
      const text = msgReviewAddress(c.language);
      addMessage(c, 'agent', text, { type: 'confirmation_prompt', action: action.type, private_address_safe: true });
      await store.saveCase(c);
      return { caseRecord: c, messages: [{ text }] };
    }
    if (observedActionKey !== action.idempotency_key) {
      addTimeline(c, 'safety', 'STALE_CONFIRMATION_HELD', 'The proposal changed while confirmation was in flight. Asked again.', 'warn');
      const prompt = c.messages.findLast((m) => m.meta?.type === 'confirmation_prompt');
      if (prompt) {
        addMessage(c, 'agent', prompt.text, { type: 'confirmation_prompt', action: action.type,
          private_address_safe: Boolean(prompt.meta?.private_address_safe) });
        replies.push({ text: prompt.text });
      }
      await store.saveCase(c);
      return { caseRecord: c, messages: replies };
    }
    c.pending_action = null;

    customerMessage.meta = { ...customerMessage.meta, public_response: 'Customer confirmed the proposed action.' };
    const confirmedRequest = actionRequest(action.type, action.payload.date, action.payload.slot);
    addTimeline(c, 'customer', 'CUSTOMER_CONFIRMED_ACTION', `Confirmed request: ${confirmedRequest ?? 'Proposed action'}`, 'ok');
    const previousWrite = c.last_write_outcome;
    if (previousWrite?.status === 'uncertain' && previousWrite.idempotency_key !== action.idempotency_key) {
      c.status = 'ACTION_UNCERTAIN';
      c.next_recommended_action = 'Verify the prior uncertain write in TMS before trying a different action.';
      addTimeline(c, 'safety', 'CONFLICTING_WRITE_HELD', 'An earlier write is uncertain. The different action was held for ops review.', 'warn');
      const text = msgActionUncertain(c.language, c.awb);
      addMessage(c, 'agent', text, { type: 'action_uncertain' });
      await store.saveCase(c);
      return { caseRecord: c, messages: [{ text }] };
    }

    // Hard server-side validation right before ANY TMS write-back!
    const validationErr = await validateBeforeWrite(action, tmsClient, now);
    if (validationErr) {
      if (action.type === 'address_update') c.draft_address = action.payload;
      c.status = 'AWAITING_CUSTOMER';
      addMessage(c, 'agent', validationErr, { type: 'validation_error' });
      addTimeline(c, 'safety', 'WRITE_BLOCKED_VALIDATION', validationErr, 'warn');
      replies.push({ text: validationErr });
      await store.saveCase(c);
      return { caseRecord: c, messages: replies };
    }

    if (action.type === 'reattempt' && tmsClient && !opts?.tmsClientOverride) {
      try {
        const shipment = await tmsClient.getShipment(c.awb);
        if (shipment.next_attempt || shipment.status === 'REATTEMPT_SCHEDULED') {
          const booked = shipment.next_attempt;
          const matches = booked?.date === action.payload.date && booked?.slot === action.payload.slot;
          c.tms_next_attempt = booked ?? null;
          c.tms_status = shipment.status;
          c.tms_action_confirmed = Boolean(matches);
          c.status = matches ? 'RESOLVED_REATTEMPT' : 'NEEDS_ATTENTION';
          if (matches) c.resolved_at = now.toISOString();
          c.next_recommended_action = matches ? 'Monitor the next courier attempt.' : 'Ops review: verify the existing booking before changing it.';
          const text = matches && booked
            ? msgAlreadyScheduledSameSlot(c.language, c.awb, booked.date, booked.slot, true)
            : msgActionUncertain(c.language, c.awb);
          addTimeline(c, 'tms', matches ? 'REATTEMPT_DUPLICATE_PREVENTED' : 'REATTEMPT_CHANGE_REQUESTED',
            'TMS already has a booking. No second booking was submitted.', matches ? 'ok' : 'warn');
          addMessage(c, 'agent', text, { type: 'booking_preflight' });
          await store.saveCase(c);
          return { caseRecord: c, messages: [{ text }] };
        }
      } catch {
        c.status = 'ACTION_UNCERTAIN';
        c.next_recommended_action = 'Ops review: verify existing bookings in TMS.';
        addTimeline(c, 'tms', 'REATTEMPT_PREFLIGHT_FAILED', 'Could not verify existing bookings. No booking was submitted.', 'warn');
        const text = msgActionUncertain(c.language, c.awb);
        addMessage(c, 'agent', text, { type: 'booking_preflight' });
        await store.saveCase(c);
        return { caseRecord: c, messages: [{ text }] };
      }
    }

    if (!tmsClient) {
      // No TMS key available -> never fake success!
      c.status = 'ACTION_UNCERTAIN';
      c.handoff_summary = `Customer confirmed ${action.type}, but no TMS API key is configured to execute write-back.`;
      c.next_recommended_action = 'Configure TMS_API_KEY and retry write-back.';
      const text = msgActionUncertain(c.language, c.awb);
      addMessage(c, 'agent', text, { type: 'tms_missing_key' });
      addTimeline(c, 'tms', 'TMS_WRITE_SKIPPED_NO_KEY', 'No TMS API key configured — marked ACTION_UNCERTAIN.', 'error');
      replies.push({ text });
    } else {
      const writeRes = await executeTmsWrite(tmsClient, c.awb, action);
      recordWriteOutcome(c, action.type, writeRes);

      if (writeRes.outcome === 'confirmed') {
        c.tms_action_confirmed = true;
        c.resolved_at = now.toISOString();
        c.tms_status = writeRes.shipment?.status || c.tms_status;
        if (writeRes.shipment?.next_attempt) c.tms_next_attempt = writeRes.shipment.next_attempt;
        if (writeRes.shipment?.payment_link) c.tms_payment_link = writeRes.shipment.payment_link;
        if (action.type === 'address_update') c.address = writeRes.shipment?.address ?? {
          line1: action.payload.line1!, landmark: action.payload.landmark!, city: action.payload.city!, pincode: action.payload.pincode!,
        };
        if (action.type === 'prepaid') c.payment_mode = writeRes.shipment?.payment_mode || 'PREPAID_PENDING';

        c.status =
          action.type === 'reattempt'
            ? 'RESOLVED_REATTEMPT'
            : action.type === 'address_update'
              ? 'RESOLVED_ADDRESS'
              : action.type === 'prepaid'
                ? 'RESOLVED_PREPAID'
                : 'RESOLVED_RTO';
        c.handoff_summary = `TMS-confirmed ${action.type}${writeRes.reconciled ? ' (reconciled after lost response)' : ''}.`;
        c.next_recommended_action =
          action.type === 'rto'
            ? 'Monitor return-to-origin (RTO) transit.'
            : action.type === 'address_update'
              ? 'Address updated. Review courier status separately for the next attempt.'
              : action.type === 'prepaid'
                ? 'Prepaid mode recorded. Payment settlement is unavailable in the sandbox.'
                : 'Monitor next courier attempt outcome.';

        addTimeline(
          c,
          'tms',
          writeRes.reconciled ? 'TMS_WRITE_RECONCILED_CONFIRMED' : 'TMS_WRITE_CONFIRMED',
          `${action.type} confirmed after ${writeRes.attempts} attempt(s).`,
          'ok',
          { reconciled: Boolean(writeRes.reconciled), attempts: writeRes.attempts },
        );

        const text = enforceNoForbiddenPromises(
          msgActionConfirmed(c.language, action, {
            awb: c.awb,
            paymentLink: writeRes.shipment?.payment_link,
            reconciled: writeRes.reconciled,
            privateAddress: Boolean(c.demo_session_id),
          }),
          c.language,
        );
        addMessage(c, 'agent', text, { type: 'action_confirmed', action: action.type,
          private_address_safe: Boolean(c.demo_session_id && action.type === 'address_update') });
        replies.push({ text });
      } else if (writeRes.outcome === 'failed_definitive') {
        c.status = 'NEEDS_ATTENTION';
        c.handoff_summary = `TMS rejected ${action.type} (HTTP ${writeRes.http_status}).`;
        c.next_recommended_action = 'Ask customer for valid input or handle manually.';
        addTimeline(c, 'tms', 'TMS_WRITE_REJECTED', c.handoff_summary, 'error', {
          http_status: writeRes.http_status,
          code: writeRes.error_code,
        });
        const text = enforceNoForbiddenPromises(
          'Our transport system could not apply the update. The operations desk can review it.',
          c.language,
        );
        addMessage(c, 'agent', text, { type: 'action_rejected' });
        replies.push({ text });
      } else {
        // UNCERTAIN (lost write response / 5xx exhausted): NEVER claim success!
        c.status = 'ACTION_UNCERTAIN';
        c.handoff_summary = `Uncertain TMS write for ${action.type} after ${writeRes.attempts} attempts. Verify shipment ${c.awb} in TMS before retrying.`;
        c.next_recommended_action = 'Verify shipment state in TMS before manual retry.';
        addTimeline(
          c,
          'tms',
          'TMS_WRITE_UNCERTAIN',
          `${action.type} outcome uncertain after ${writeRes.attempts} attempts.`,
          'error',
        );
        const text = enforceNoForbiddenPromises(msgActionUncertain(c.language, c.awb), c.language);
        addMessage(c, 'agent', text, { type: 'action_uncertain' });
        replies.push({ text });
      }
    }
  }

  c.updated_at = now.toISOString();
  await store.saveCase(c);
  return { caseRecord: c, messages: replies };
}

async function validateBeforeWrite(
  action: PendingAction,
  tmsClient: TmsClient | null,
  now: Date,
): Promise<string | null> {
  if (action.type === 'reattempt') {
    const d = action.payload.date || '';
    const s = action.payload.slot || '';
    const dv = validateReattemptDate(d, now);
    if (!dv.valid) return dv.message || 'Invalid re-attempt date.';
    if (!validateSlot(s)) return 'Invalid slot. Must be morning, afternoon, or evening.';
  }
  if (action.type === 'address_update') {
    const p = action.payload;
    if (!p.line1 || !p.landmark || !p.city || !p.pincode) return 'Please complete the required address fields.';
    if (!isValidPincodeFormat(p.pincode)) return 'Enter a valid six-digit pincode.';
    if (!tmsClient) return 'The transport system is unavailable. The address was not changed.';
    try {
      const check = await tmsClient.checkPincode(p.pincode);
      if (!check.valid || !check.serviceable) return 'This pincode is not serviceable. The address was not changed.';
    } catch {
      return 'The transport system could not verify serviceability. The address was not changed.';
    }
  }
  return null;
}

function executeTmsWrite(tmsClient: TmsClient, awb: string, action: PendingAction): Promise<TmsWriteResult> {
  if (action.type === 'reattempt') {
    return tmsClient.scheduleReattempt(
      awb,
      {
        date: action.payload.date!,
        slot: action.payload.slot!,
        note: action.payload.note,
      },
      action.idempotency_key,
    );
  }
  if (action.type === 'address_update') {
    return tmsClient.updateAddress(
      awb,
      {
        line1: action.payload.line1!,
        landmark: action.payload.landmark!,
        city: action.payload.city!,
        pincode: action.payload.pincode!,
      },
      action.idempotency_key,
    );
  }
  if (action.type === 'prepaid') {
    return tmsClient.switchToPrepaid(awb, action.idempotency_key);
  }
  return tmsClient.confirmRto(awb, action.payload.reason || 'customer_refused', action.idempotency_key);
}

function recordWriteOutcome(c: ConversationCase, action: string, res: TmsWriteResult) {
  c.last_write_outcome = {
    action,
    status: res.outcome,
    idempotency_key: res.idempotency_key,
    reconciled: res.reconciled,
    error: action === 'address_update' && res.error ? 'Transport system did not confirm the address update.' : res.error,
    attempts: res.attempts,
    at: new Date().toISOString(),
  };
}

// --- One-reminder policy & ops handoff ---

export async function processCaseReminder(
  conversationId: string,
  opts?: { now?: Date },
): Promise<{ action: 'sent_reminder' | 'handed_to_ops' | 'skipped'; reason?: string; caseRecord: ConversationCase | null }> {
  const observed = await getStore().getCase(conversationId);
  if (!observed) return { action: 'skipped', reason: 'not_found', caseRecord: null };
  return withLock(caseLock(observed), () => processCaseReminderUnlocked(conversationId, opts));
}

async function processCaseReminderUnlocked(conversationId: string, opts?: { now?: Date }): ReturnType<typeof processCaseReminder> {
  const store = getStore();
  const cfg = getAppConfig();
  const now = opts?.now ?? new Date();
  const c = await store.getCase(conversationId);
  if (!c) return { action: 'skipped', reason: 'not_found', caseRecord: null };

  if (await isPhoneBlocked(c)) return { action: 'skipped', reason: 'opted_out', caseRecord: c };
  const eligibility = getReminderAction(c, now.getTime());
  if (eligibility.action === 'skipped') return { action: 'skipped', reason: eligibility.reason, caseRecord: c };

  if (eligibility.action === 'handed_to_ops') {
    c.status = 'HANDED_TO_OPS';
    c.handoff_due_at = null;
    c.handoff_summary = `No customer reply after initial outreach and 1 reminder (max-reminder policy). Handed to ops desk.`;
    c.next_recommended_action = 'Manual desk call / WhatsApp follow-up.';
    c.updated_at = now.toISOString();
    addTimeline(c, 'safety', 'HANDED_TO_OPS', c.handoff_summary, 'warn');
    await store.saveCase(c);
    return { action: 'handed_to_ops', caseRecord: c };
  }

  const brandCfg = await store.getBrandConfig(c.brand, c.demo_session_id);
  c.language = selectBrandLanguage(c.language, brandCfg);
  const reminderText = buildReminderMessage(c.language, c.brand, c.awb);
  addMessage(c, 'agent', reminderText, { type: 'reminder', reminder_no: 1 });
  c.reminder_sent = true;
  c.reminder_sent_at = now.toISOString();
  c.reminder_due_at = null;
  c.handoff_due_at = new Date(now.getTime() + cfg.opsHandoffDelayMinutes * 60 * 1000).toISOString();
  c.status = 'REMINDER_SENT';
  c.next_recommended_action = `Awaiting reply after final reminder; ops handoff at ${c.handoff_due_at}.`;
  c.updated_at = now.toISOString();
  addTimeline(c, 'agent', 'REMINDER_SENT', 'Single allowed reminder sent (1/1). Next step on no-reply: hand to ops.', 'info');
  await store.saveCase(c);
  return { action: 'sent_reminder', caseRecord: c };
}

export async function processAllDueReminders(now: Date = new Date()) {
  const store = getStore();
  const cases = await store.listCases();
  const dueAt = (c: ConversationCase) => Date.parse((c.reminder_sent ? c.handoff_due_at : c.reminder_due_at) ?? '');
  const due = cases.filter((c) => !c.sandbox_example && getReminderAction(c, now.getTime()).action !== 'skipped')
    .sort((a, b) => dueAt(a) - dueAt(b));
  const summary = { checked: cases.length, reminders_sent: 0, handed_to_ops: 0, skipped: cases.length - due.length, busy: 0 };
  for (let offset = 0; offset < due.length && offset < 100; offset += 10) {
    await Promise.all(due.slice(offset, offset + 10).map(async (c) => {
      try {
        const res = await processCaseReminder(c.conversation_id, { now });
        if (res.action === 'sent_reminder') summary.reminders_sent++;
        else if (res.action === 'handed_to_ops') summary.handed_to_ops++;
        else summary.skipped++;
      } catch (err) {
        if (!(err instanceof CaseBusyError)) throw err;
        summary.busy++;
      }
    }));
  }
  summary.skipped += Math.max(0, due.length - 100);
  return summary;
}

export async function pollTmsOpenNdrs(opts?: {
  apiKey?: string;
  maxPages?: number;
  perPage?: number;
  demoSessionId?: string;
  scheduled?: boolean;
}) {
  const cfg = getAppConfig();
  const apiKey = opts?.apiKey || cfg.tmsApiKey;
  if (!apiKey) {
    throw new Error('No TMS API key provided or configured (set TMS_API_KEY).');
  }
  const client = new TmsClient({ apiKey, deadlineAt: Date.now() + 30_000 });
  const store = getStore();
  const perPage = Math.min(50, Math.max(1, Math.trunc(opts?.perPage ?? 20)));
  const cursorKey = `${hashApiKey(apiKey)}:${perPage}`;
  const startPage = opts?.scheduled ? await store.getPollPage(cursorKey) : 1;
  const maxPages = opts?.maxPages ?? 1;
  let fetched = 0;
  let created = 0;
  let deduplicated = 0;

  async function ingest(page: number) {
    const { data, nextPage } = await client.readOpenNdrPages({ maxPages: 1, perPage, page });
    fetched += data.length;
    for (let offset = 0; offset < data.length; offset += 8) {
      const results = await Promise.allSettled(data.slice(offset, offset + 8).map(async (ndr) => {
        const res = await startConversationFromNdr(ndr, {
          source: 'poll', tmsApiKey: apiKey, demoSessionId: opts?.demoSessionId, skipIfExists: true,
        });
        if (res.deduplicated) deduplicated++;
        else created++;
      }));
      // Keep the poll lease until every started import has settled. Resume this page on retry.
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    return nextPage;
  }

  const refreshHead = opts?.scheduled && startPage > 1 && maxPages > 1;
  if (refreshHead) await ingest(1);
  let page: number | null = startPage;
  for (let count = refreshHead ? 1 : 0; count < maxPages && page !== null; count++) {
    page = await ingest(page);
    // A failing later page can be retried without discarding fully imported pages.
    if (opts?.scheduled) await store.setPollPage(cursorKey, page ?? 1);
  }
  return opts?.scheduled ? { fetched, created, deduplicated, page: startPage, next_page: page ?? 1 }
    : { fetched, created, deduplicated };
}

export async function setHumanTakeover(conversationId: string, takeover: boolean, operatorName = 'Ops Agent') {
  const observed = await getStore().getCase(conversationId);
  if (!observed) return null;
  return withLock(caseLock(observed), () => setHumanTakeoverUnlocked(conversationId, takeover, operatorName));
}

async function setHumanTakeoverUnlocked(conversationId: string, takeover: boolean, operatorName: string) {
  const store = getStore();
  const c = await store.getCase(conversationId);
  if (!c) return null;
  if (await isPhoneBlocked(c)) throw new Error('Customer has opted out (STOP).');
  applyHumanTakeover(c, takeover, operatorName, new Date().toISOString());
  await store.saveCase(c);
  return c;
}

function applyHumanTakeover(c: ConversationCase, takeover: boolean, operatorName: string, at: string) {
  c.human_takeover = takeover;
  c.takeover_by = takeover ? operatorName : null;
  c.takeover_at = takeover ? at : null;
  if (takeover) {
    c.reminder_due_at = null;
    c.handoff_due_at = null;
    c.next_recommended_action = `Paused — handled by ${operatorName}.`;
    addTimeline(c, 'operator', 'HUMAN_TAKEOVER', `Automation paused by ${operatorName}.`, 'warn');
  } else {
    c.next_recommended_action = 'Automation resumed.';
    addTimeline(c, 'operator', 'AUTOMATION_RESUMED', `Automation resumed by ${operatorName}.`, 'info');
  }
  c.updated_at = at;
}

export async function sendOperatorMessage(conversationId: string, text: string, operatorName = 'Ops Agent') {
  const observed = await getStore().getCase(conversationId);
  if (!observed) return null;
  return withLock(caseLock(observed), () => sendOperatorMessageUnlocked(conversationId, text, operatorName));
}

async function sendOperatorMessageUnlocked(conversationId: string, text: string, operatorName: string) {
  const store = getStore();
  const c = await store.getCase(conversationId);
  if (!c) return null;
  if (await isPhoneBlocked(c)) {
    throw new Error('Cannot send message: customer has opted out (STOP).');
  }
  const clean = enforceNoForbiddenPromises(text.trim(), c.language);
  const blockedPromise = clean !== text.trim();
  const privateAddressTurn = c.reason_code === 'ADDRESS_ISSUE' || c.pending_action?.type === 'address_update' ||
    extractAddressComponents(clean).looksLikeAddress;
  addMessage(c, 'operator', addressProtectionConfigured() && !c.address_data_unreadable ? clean : maskPiiInText(clean),
    { operator: operatorName, promise_filtered: blockedPromise, ...(privateAddressTurn ? { type: 'private_address_input' } : {}) });
  addTimeline(
    c,
    'operator',
    blockedPromise ? 'OPERATOR_MSG_FILTERED' : 'OPERATOR_MSG_SENT',
    blockedPromise
      ? `${operatorName} message blocked by promise guard and replaced with safe reply.`
      : c.human_takeover
        ? `${operatorName} sent manual reply (automation paused).`
        : `${operatorName} sent manual reply (note: automation still active).`,
    blockedPromise ? 'warn' : 'ok',
  );
  c.updated_at = new Date().toISOString();
  await store.saveCase(c);
  return c;
}
