'use client';

import { useRef, useState } from 'react';
import type { ConversationCase, Language } from './types';

type CreatedCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;
type CreateInput = { reason_code: string; language: Language; customer_name: string };
const storageKey = 'dellos:sandbox-create-request';
const unknownOutcome = 'DellOS could not confirm the result. Check this attempt again to recover any case already created.';

export function useSandboxCreate() {
  const active = useRef(false);
  const request = useRef<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<{ text: string; check: boolean } | null>(null);

  async function create(input: CreateInput): Promise<CreatedCase | null> {
    if (active.current) return null;
    active.current = true;
    setCreating(true);
    setFailure(null);
    try {
      if (!request.current) {
        try { request.current = sessionStorage.getItem(storageKey); } catch { /* Keep the key in memory. */ }
        request.current ||= crypto.randomUUID();
        try { sessionStorage.setItem(storageKey, request.current); } catch { /* Keep the key in memory. */ }
      }

      const submit = () => fetch('/api/tms/sandbox-ndr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': request.current! },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(45_000),
      });
      let response = await submit();
      if (response.status === 428) response = await submit();
      const payload = await response.json().catch(() => null) as { case?: CreatedCase; error?: string; code?: string } | null;
      if (!response.ok || !payload?.case?.conversation_id) {
        setFailure({
          text: payload?.error || unknownOutcome,
          check: !payload || response.ok || payload.code === 'sandbox_creation_unconfirmed' || payload.code === 'sandbox_creation_pending',
        });
        return null;
      }
      request.current = null;
      try { sessionStorage.removeItem(storageKey); } catch { /* Case creation has already been confirmed. */ }
      return payload.case;
    } catch {
      setFailure({ text: unknownOutcome, check: true });
      return null;
    } finally {
      active.current = false;
      setCreating(false);
    }
  }

  return { create, creating, failure };
}
