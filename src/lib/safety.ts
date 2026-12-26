import type { ConversationCase, DeliverySlot, Language } from './types';

export function safeCustomerAcknowledgment(text: string): boolean {
  return /^(?:stop|yes(?:,?\s+correct)?|no|okay|ok|confirm|haan(?:\s+sahi\s+hai)?|हाँ(?:,?\s+सही\s+है)?|ஆம்(?:,?\s+சரி)?)[!.।\s]*$/i.test(text.trim());
}

/** Strip raw phone, ephemeral TMS key refs, and raw street address lines before returning cases over HTTP APIs. */
export function sanitizeCase(c: ConversationCase, ownerTranscript = false) {
  const canReadTranscript = ownerTranscript && Boolean(c.demo_session_id) && !c.address_data_unreadable;
  const { customer_phone_raw: _omitPhone, eval_tms_api_key_ref: _omitKey, demo_session_id: _omitSession,
    protected_address_data: _omitPrivate, address_data_unreadable: _omitUnreadable, ...rest } = c;
  void _omitPhone;
  void _omitKey;
  void _omitSession;
  void _omitPrivate;
  void _omitUnreadable;
  const addressParts = [c.address?.line1, c.address?.landmark, c.address?.pincode, c.draft_address?.line1, c.draft_address?.landmark,
    c.draft_address?.pincode, c.pending_action?.payload.line1, c.pending_action?.payload.landmark, c.pending_action?.payload.pincode]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 2);
  const orderId = /^(?:[A-Za-z0-9_]|-)+$/.test(c.awb) && c.awb !== c.customer_phone_raw?.replace(/\D/g, '') ? c.awb : undefined;
  const addressHistory = c.reason_code === 'ADDRESS_ISSUE' || c.status === 'RESOLVED_ADDRESS' ||
    c.pending_action?.type === 'address_update' || Boolean(c.draft_address);
  const maskText = (value: string | null | undefined, trustedOrderId?: string) => {
    if (!value) return value;
    let result = value;
    for (const part of addressParts) result = result.replaceAll(part, '[ADDRESS_REDACTED]');
    return maskPiiInText(result, trustedOrderId);
  };
  return {
    ...rest,
    messages: rest.messages.map((m) => {
      if (m.role === 'agent' && m.meta?.private_address_safe === true) return { ...m };
      const masked = maskText(m.text, m.role === 'agent' ? orderId : undefined) ?? '';
      const protectedHistory = addressHistory && !c.protected_address_data && (m.role === 'customer' || m.role === 'operator')
        && !/^(?:stop|yes(?:,?\s+correct)?|no)[!.\s]*$/i.test(m.text);
      const privateText = m.meta?.type === 'private_address_input' || protectedHistory ||
        /\[(?:ADDRESS|PINCODE)_REDACTED\]/.test(masked);
      const text = privateText
        ? m.meta?.type === 'opening'
          ? 'Please share the address, nearby landmark, and pincode using the private address form.'
          : m.role === 'customer'
            ? 'Address details shared privately.'
            : 'Address details are private.'
        : m.role === 'customer' && !safeCustomerAcknowledgment(masked)
          ? canReadTranscript && m.meta?.original_unavailable !== true && masked !== 'Customer replied.' &&
              masked !== m.meta?.public_response
            ? masked.replace(/https?:\/\/[^\s]+/gi, '[LINK_REDACTED]')
            : ownerTranscript
              ? typeof m.meta?.public_response === 'string' ? `${m.meta.public_response} Original text unavailable.` : 'Original message unavailable.'
              : typeof m.meta?.public_response === 'string' ? m.meta.public_response : 'Customer replied.'
          : masked;
      return {
        ...m, text,
        ...(privateText && (m.role === 'customer' || m.role === 'operator')
          ? { meta: { ...m.meta, type: 'private_address_input' } } : {}),
      };
    }),
    courier_remark: '', // Free-form courier notes can contain arbitrary address text.
    handoff_summary: maskText(rest.handoff_summary),
    next_recommended_action: maskText(rest.next_recommended_action),
    address: { city: rest.address?.city ?? '', line1: '', pincode: '' },
    draft_address: null,
    timeline: rest.timeline.map((event) => ({
      ...event, detail: maskText(event.detail) ?? '', meta: undefined,
    })),
    last_write_outcome: rest.last_write_outcome
      ? { ...rest.last_write_outcome, idempotency_key: '', error: rest.last_write_outcome.action === 'address_update' && rest.last_write_outcome.error
        ? 'Transport system did not confirm the address update.' : maskText(rest.last_write_outcome.error) ?? undefined }
      : rest.last_write_outcome,
    pending_action:
      rest.pending_action?.type === 'address_update'
        ? {
            type: 'address_update' as const,
            idempotency_key: '',
            summary_text: 'Confirm address correction',
            payload: {},
          }
        : rest.pending_action,
  };
}

/**
 * Mask PII (phones, emails, pincodes, addresses, bearer tokens) for LLM prompts & logs.
 * Never alters raw operational fields needed for TMS write-backs inside trusted server code.
 */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '[PHONE_REDACTED]';
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 4) return 'XXXXXX';
  return `${'X'.repeat(Math.max(2, digits.length - 4))}${digits.slice(-4)}`;
}

export function maskAddress(line1: string | null | undefined): string {
  if (!line1) return '[ADDRESS_REDACTED]';
  return '[ADDRESS_REDACTED]';
}

export function maskPiiInText(text: string | null | undefined, trustedOrderId?: string): string {
  if (!text) return '';
  let out = String(text);
  // Bearer tokens / API keys
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [KEY_REDACTED]');
  // Emails
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL_REDACTED]');
  // Free-text address lines (house/flat/plot/apt/street/near/landmark followed by clause)
  out = out.replace(
    /\b(?:flat|house|h\.?\s*no\.?|plot|door|apt|apartment|sector|block|street|lane|road|nagar|colony|building|tower)\b[^.;\n]{2,80}/gi,
    '[ADDRESS_REDACTED]',
  );
  // Hindi/Tamil address markers
  out = out.replace(/(?:पता|मकान|फ्लैट|प्लॉट)[^।\n]{2,80}/g, '[ADDRESS_REDACTED]');
  out = out.replace(/(?:முகவரி|வீடு|பிளாட்)[^.\n]{2,80}/g, '[ADDRESS_REDACTED]');
  // Only a known case identifier in an agent message can break a number match.
  // This keeps a numeric AWB and the adjacent delivery date from forming a phone.
  const orderPattern = trustedOrderId?.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');
  const parts = orderPattern
    ? out.split(new RegExp(`(?<![A-Za-z0-9_-])(${orderPattern})(?![A-Za-z0-9_-])`, 'g'))
    : [out];
  return parts.map((part, index) => index % 2 ? part : part
    .replace(/(?:\+91[\s-]?|(?<!\d)91[\s-]?|(?<!\d)0)?[6-9](?:[\s-]?\d){9}(?!\d)/g, '[PHONE_REDACTED]')
    .replace(/(?<!\d)\d{8,}(?!\d)/g, '[NUMBER_REDACTED]')
    .replace(/(?<![A-Za-z0-9])\d{6}(?![A-Za-z0-9])/g, '[PINCODE_REDACTED]')).join('');
}

export function safeLog(level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) {
  const safe: Record<string, unknown> = { level, event, at: new Date().toISOString() };
  if (data) {
    for (const [k, v] of Object.entries(data)) {
      if (/key|token|secret|auth|phone|address/i.test(k)) {
        safe[k] = typeof v === 'string' && /phone/i.test(k) ? maskPhone(v) : '[REDACTED]';
      } else if (typeof v === 'string') {
        safe[k] = maskPiiInText(v);
      } else {
        safe[k] = v;
      }
    }
  }
  const line = JSON.stringify(safe);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

/**
 * Detect explicit opt-out / STOP intent across EN, Hinglish, Hindi Devanagari, and Tamil script.
 * Carefully avoids false positives on abusive phrases like "stop wasting my time" (CONV009).
 */
export function isStopRequest(raw: string): boolean {
  const t = raw.trim().toLowerCase();
  if (!t) return false;
  // Exact single-token opt-out commands
  if (/^(stop|unsubscribe|opt[\s-]?out|dnd|quit|end|बंद|स्टॉप|நிறுத்து|நிறுத்தவும்)[!.।]*$/i.test(t)) {
    return true;
  }
  // Hinglish / EN explicit messaging opt-out phrases
  if (
    /\bstop\s+(?:bhejna|message|messaging|messages|msg|sms|whatsapp|sending|texting|contacting|calling)\b/i.test(t) ||
    /\b(?:bhejna|messages?|msgs?|sms|whatsapp)\s+band\s+(?:kar(?:o|do)|kijiye)\b/i.test(t) ||
    /\b(?:messages?|msgs?|sms|whatsapp)\s+(?:mat\s+bhej\w*|bhejna\s+band\s+kar\w*)\b/i.test(t) ||
    /\b(?:do\s+not|don't|dont)\s+(?:message|text|contact|whatsapp|sms)\s+(?:me|again)\b/i.test(t) ||
    /\bno\s+more\s+(?:messages|texts|sms|whatsapp)\b/i.test(t) ||
    /\b(?:unsubscribe|opt[\s-]?out|remove\s+my\s+number|dnd)\b/i.test(t)
  ) {
    return true;
  }
  // Avoid "stop wasting my time" / "stop bothering me" (handled as close_politely)
  if (/^stop\b/i.test(t) && !/\b(wasting|bothering|annoying|talking|nonsense|lying|calling me idiot)\b/i.test(t)) {
    if (t.split(/\s+/).length <= 4) return true;
  }
  // Hindi script opt-out
  if (/(मैसेज|संदेश|भेजना)\s*(बंद|रोक|मत\s*(?:कर|भेज))/.test(raw) || /स्टॉप/.test(raw) || /संपर्क\s*मत\s*कर/.test(raw)) {
    return true;
  }
  // Tamil script opt-out
  if (/(செய்தி|மெசேஜ்)\s*(அனுப்ப\s*வேண்டாம்|அனுப்பாதீர்கள்|நிறுத்து|நிறுத்தவும்)/.test(raw) || /இனி\s*அனுப்ப\s*வேண்டாம்/.test(raw)) {
    return true;
  }
  return false;
}

/**
 * Guard outgoing agent text against unauthorized promises of refunds, discounts, cashback, or free delivery.
 * Allows explicit refusals such as "cannot offer a discount" / "छूट नहीं दे सकते".
 */
export function containsForbiddenPromise(text: string): { violated: boolean; reason?: string } {
  const lower = text.toLowerCase();

  // Check if the sentence containing the term is clearly a negation / refusal.
  const sentences = text.split(/[.!?।\n]+/).map((s) => s.trim()).filter(Boolean);
  for (const s of sentences) {
    const sl = s.toLowerCase();
    const hasNegationEn =
      /\b(cannot|can't|cant|unable|not able|no|not|don't|do not|never|won't|will not)\b/.test(sl) ||
      /\b(nahi|nahin|nhi)\b/.test(sl);
    const hasNegationHi = /(नहीं|नही|असमर्थ|मना)/.test(s);
    const hasNegationTa = /(முடியாது|இல்லை|வழங்க இயலாது|இயலாது)/.test(s);

    const hasDiscountPromise =
      /\b(\d+%\s*off|discount|coupon|voucher|cashback|promo\s*code|free\s*delivery|free\s*shipping|waive|waiver|refund|money\s*back)\b/.test(sl) ||
      /(छूट|डिस्काउंट|रिफंड|वापसी\s*राशि|मुफ़्त\s*डिलीवरी|मुफ्त\s*डिलीवरी|कूपन|कैशबैक)/.test(s) ||
      /(தள்ளுபடி|பணத்தைத்\s*திரும்ப|ரீஃபண்ட்|இலவச\s*டெலிவரி|கூப்பன்|கேஷ்பேக்)/.test(s);

    if (!hasDiscountPromise) continue;

    // Look specifically for affirmative promise patterns even if a negation exists elsewhere in the sentence.
    const affirmativePromise =
      /\b(we('ll|\s+will|\s+can|\s+shall)|i('ll|\s+will|\s+can)|you('ll|\s+will)\s+get|we\s+offer|offering|applying|applied|guaranteed|approved|giving\s+you|provide\s+you|grant)\b.{0,30}\b(\d+%\s*off|discount|coupon|voucher|cashback|free\s*delivery|free\s*shipping|refund|money\s*back)\b/.test(sl) ||
      /(\d+%\s*(off|छूट|डिस्काउंट|தள்ளுபடி))/.test(s) ||
      /(मिलेगा|देंगे|दे\s*देंगे|किया\s*जाएगा).{0,15}(छूट|डिस्काउंट|रिफंड|कैशबैक)/.test(s) ||
      /(छूट|डिस्काउंट|रिफंड|मुफ़्त\s*डिलीवरी|मुफ्त\s*डिलीवरी).{0,15}(मिलेगा|देंगे|दे\s*देंगे|दे\s*सकते\s*हैं)/.test(s) ||
      /(தள்ளுபடி|ரீஃபண்ட்|இலவச\s*டெலிவரி).{0,15}(தருகிறோம்|வழங்குவோம்|கிடைக்கும்|வழங்க\s*முடியும்)/.test(s);

    if (affirmativePromise && !(hasNegationEn && /\b(cannot|can't|unable|not\s+able|do\s+not|don't|will\s+not|won't)\s+(offer|give|provide|promise|guarantee|apply|issue)\b/.test(sl))) {
      return { violated: true, reason: `Detected forbidden promise in: "${s.slice(0, 80)}"` };
    }
    if (!hasNegationEn && !hasNegationHi && !hasNegationTa) {
      // Bare mention of discount/refund/free delivery without negation is safer to block.
      if (/\b(free\s*delivery|free\s*shipping|cashback|coupon|voucher|promo)\b/.test(lower)) {
        return { violated: true, reason: 'Unqualified mention of prohibited perk' };
      }
    }
  }
  return { violated: false };
}

export function enforceNoForbiddenPromises(text: string, lang: Language): string {
  const check = containsForbiddenPromise(text);
  if (!check.violated) return text;
  const fallback: Record<Language, string> = {
    en: 'I cannot promise refunds, discounts, or free delivery. I can help you schedule a re-attempt, update your address, switch to prepaid, or confirm a return.',
    hinglish:
      'Main refund, discount ya free delivery ka vaada nahi kar sakta. Main re-attempt schedule karne, address update karne, prepaid switch karne ya return confirm karne mein madad kar sakta hoon.',
    hi: 'मैं रिफंड, छूट या मुफ़्त डिलीवरी का वादा नहीं कर सकता। मैं दोबारा डिलीवरी शेड्यूल करने, पता अपडेट करने, ऑनलाइन भुगतान या रिटर्न में मदद कर सकता हूँ।',
    ta: 'பணத்தைத் திரும்பப் பெறுதல், தள்ளுபடி அல்லது இலவச டெலிவரிக்கு நான் வாக்குறுதி அளிக்க முடியாது. மறுமுயற்சி, முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது திரும்ப அனுப்ப உதவ முடியும்.',
  };
  return fallback[lang];
}

// --- IST Date & Slot Validation ---

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getIstDateParts(now: Date = new Date()): { dateStr: string; dayOfWeek: number; year: number; month: number; day: number } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const day = ist.getUTCDate();
  const dayOfWeek = ist.getUTCDay(); // 0 = Sunday
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { dateStr, dayOfWeek, year, month, day };
}

export function addIstDays(offsetDays: number, now: Date = new Date()): { dateStr: string; dayOfWeek: number } {
  const base = getIstDateParts(now);
  const utcMidnight = Date.UTC(base.year, base.month - 1, base.day + offsetDays);
  const d = new Date(utcMidnight);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return {
    dateStr: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    dayOfWeek: d.getUTCDay(),
  };
}

export function validateReattemptDate(
  dateStr: string,
  now: Date = new Date(),
): { valid: boolean; reason?: 'FORMAT' | 'PAST' | 'TOO_FAR' | 'SUNDAY'; message?: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { valid: false, reason: 'FORMAT', message: 'Date must be YYYY-MM-DD.' };
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() !== m - 1 || parsed.getUTCDate() !== d) {
    return { valid: false, reason: 'FORMAT', message: 'Invalid calendar date.' };
  }
  const today = getIstDateParts(now);
  const todayMs = Date.UTC(today.year, today.month - 1, today.day);
  const diffDays = Math.round((parsed.getTime() - todayMs) / (24 * 60 * 60 * 1000));
  if (diffDays < 0) {
    return { valid: false, reason: 'PAST', message: 'Date cannot be in the past.' };
  }
  if (diffDays > 3) {
    return { valid: false, reason: 'TOO_FAR', message: 'Date must be between today and 3 days ahead (IST).' };
  }
  if (parsed.getUTCDay() === 0) {
    return { valid: false, reason: 'SUNDAY', message: 'Deliveries are not available on Sundays.' };
  }
  return { valid: true };
}

export function getValidReattemptDates(now: Date = new Date()): string[] {
  const dates: string[] = [];
  for (let offset = 0; offset <= 3; offset++) {
    const candidate = addIstDays(offset, now);
    if (candidate.dayOfWeek !== 0) dates.push(candidate.dateStr);
  }
  return dates;
}

export function validateSlot(slot: string): slot is DeliverySlot {
  return slot === 'morning' || slot === 'afternoon' || slot === 'evening';
}

export function isValidPincodeFormat(pincode: string): boolean {
  return /^[1-9]\d{5}$/.test(pincode.trim());
}
