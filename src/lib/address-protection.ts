import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { sanitizeCase } from './safety';
import type { AddressReview, ConversationCase, PendingAction } from './types';

const version = 'v1';
const unavailableMessage = 'Private address details are unavailable. Ask the sandbox operator to check the address encryption key.';

export class AddressDataUnavailableError extends Error {
  constructor() {
    super(unavailableMessage);
    this.name = 'AddressDataUnavailableError';
  }
}

function getAddressKey(): Buffer | null {
  const encoded = process.env.ADDRESS_DATA_KEY;
  if (!encoded || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 && key.toString('base64') === encoded ? key : null;
}

export function addressProtectionConfigured(): boolean {
  return getAddressKey() !== null;
}

export function requireAddressProtection(c: ConversationCase): void {
  if (!addressProtectionConfigured() || c.address_data_unreadable) throw new AddressDataUnavailableError();
}

export function addressReviewRevision(pending: PendingAction): string {
  return pending.address_review_id ?? pending.idempotency_key;
}

export function readPendingAddressReview(c: ConversationCase): AddressReview | null {
  if (c.opted_out || c.human_takeover || c.pending_action?.type !== 'address_update') return null;
  requireAddressProtection(c);
  const { line1, landmark, city, pincode } = c.pending_action.payload;
  if (!line1 || !landmark || !city || !pincode) throw new AddressDataUnavailableError();
  return { revision: addressReviewRevision(c.pending_action), address: { line1, landmark, city, pincode } };
}

type PrivateCaseData = {
  address: ConversationCase['address'];
  draft: ConversationCase['draft_address'];
  proposal: PendingAction | null;
  texts: Record<string, string>;
  remark: string;
};

function associatedData(c: ConversationCase): Buffer {
  return Buffer.from(JSON.stringify(['dellos-address', version, c.conversation_id, c.demo_session_id ?? null]));
}

/** Persistence projection. Secret values are restored only on a single-case server read. */
export function encodeCase(c: ConversationCase): ConversationCase {
  const { address_data_unreadable, ...base } = c;
  const key = getAddressKey();
  // Preserve historical plaintext rows until the key is configured and the row can be migrated.
  if (!key && !c.protected_address_data && (c.address.line1 || c.address.pincode || c.draft_address)) return base;

  const safe = sanitizeCase(c);
  let sealed = c.protected_address_data;
  if (key && !address_data_unreadable) {
    const data: PrivateCaseData = {
      address: c.address,
      draft: c.draft_address,
      proposal: c.pending_action?.type === 'address_update' ? c.pending_action : null,
      texts: Object.fromEntries(c.messages.map((message) => [message.id, message.text])),
      remark: c.courier_remark,
    };
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(associatedData(c));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    sealed = [version, nonce.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
  }

  return {
    ...base,
    protected_address_data: sealed,
    address: safe.address,
    draft_address: c.draft_address ? {} : null,
    pending_action: c.pending_action?.type === 'address_update'
      ? { ...c.pending_action, payload: {}, summary_text: 'Review address correction' }
      : c.pending_action,
    courier_remark: safe.courier_remark,
    messages: safe.messages,
    timeline: safe.timeline,
    last_write_outcome: safe.last_write_outcome && c.last_write_outcome
      ? { ...safe.last_write_outcome, idempotency_key: c.last_write_outcome.idempotency_key } : safe.last_write_outcome,
    handoff_summary: safe.handoff_summary,
    next_recommended_action: safe.next_recommended_action,
  };
}

export function decodeCase(c: ConversationCase): ConversationCase {
  if (!c.protected_address_data) return c;
  const key = getAddressKey();
  if (key) {
    try {
      const parts = c.protected_address_data.split('.');
      const [format, nonce, tag, ciphertext] = parts;
      if (parts.length !== 4 || format !== version || Buffer.from(nonce, 'base64url').length !== 12) {
        throw new Error('Unsupported address data format');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64url'), { authTagLength: 16 });
      decipher.setAAD(associatedData(c));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const clear = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]);
      const data = JSON.parse(clear.toString('utf8')) as PrivateCaseData;
      return {
        ...c,
        address: data.address,
        draft_address: c.draft_address ? data.draft : null,
        pending_action: data.proposal && c.pending_action?.type === 'address_update' &&
          addressReviewRevision(c.pending_action) === addressReviewRevision(data.proposal) ? data.proposal : c.pending_action,
        messages: c.messages.map((message) => ({ ...message, text: data.texts[message.id] ?? message.text })),
        courier_remark: data.remark,
      };
    } catch {
      // Leave the original ciphertext intact. Other case actions, including STOP, can proceed.
    }
  }
  return { ...c, address_data_unreadable: true };
}
