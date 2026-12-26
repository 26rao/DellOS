'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AddressReview, ConversationCase, TmsAddress } from '@/lib/types';

type SafeCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;
type AddressFields = Required<TmsAddress>;

const fields = [
  { name: 'line1', label: 'Street and house or flat number', max: 200 },
  { name: 'landmark', label: 'Nearby landmark', max: 120 },
  { name: 'city', label: 'City', max: 80 },
  { name: 'pincode', label: 'Pincode', max: 12 },
] as const;

export function CustomerAddressReview({ caseRecord, disabled, onUpdate, onRefresh }: {
  caseRecord: SafeCase;
  disabled: boolean;
  onUpdate: (c: SafeCase) => void;
  onRefresh: () => void;
}) {
  const [view, setView] = useState<{ review: AddressReview; updatedAt: string } | null>(null);
  const [form, setForm] = useState<AddressFields | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  const editing = Boolean(form);
  const panelOpen = Boolean(form || view);
  useEffect(() => {
    if (panelOpen) panel.current?.querySelector<HTMLElement>('h3')?.focus();
  }, [panelOpen, editing]);

  if (caseRecord.opted_out || caseRecord.human_takeover) return null;

  const pending = caseRecord.pending_action?.type === 'address_update';
  if (!pending && caseRecord.status === 'RESOLVED_ADDRESS' && caseRecord.tms_action_confirmed) {
    return <p role="status" className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900">
      Address updated in TMS. Check the shipment for the next delivery attempt.
    </p>;
  }
  const review = pending && view?.updatedAt === caseRecord.updated_at ? view.review : null;
  const path = `/api/cases/${caseRecord.conversation_id}`;

  const call = async (mode: 'review' | 'edit' | 'confirm') => {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'edit' ? form : mode === 'confirm' && review
        ? { text: 'Yes, correct.', address_revision: review.revision }
        : null;
      const res = await fetch(`${path}/${mode === 'confirm' ? 'chat' : 'address-review'}`, {
        cache: 'no-store',
        signal: controller.signal,
        ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      const json = await res.json() as { review?: AddressReview | null; case?: SafeCase; error?: string };
      if (controller.signal.aborted) return;
      if (mode === 'confirm' || res.status === 409) setView(null);
      if (res.status === 409) onRefresh();
      if (!res.ok) throw new Error(json.error || 'Address review is unavailable.');
      if (mode === 'review') {
        if (!json.review) {
          onRefresh();
          throw new Error('There is no address proposal to review.');
        }
        setView({ review: json.review, updatedAt: caseRecord.updated_at });
      } else if (json.case) {
        onUpdate(json.case);
        if (mode === 'edit' && json.case.pending_action?.type !== 'address_update') {
          setError(json.case.messages.at(-1)?.text || 'The address is not ready to confirm.');
        } else {
          setForm(null);
          setView(null);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Address review is unavailable.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const startEdit = () => {
    setForm(review?.address ?? { line1: '', landmark: '', city: caseRecord.address.city, pincode: '' });
    setView(null);
    setError(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void call('edit');
  };

  return (
    <section ref={panel} aria-label="Private address correction" className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-700">
      {form ? (
        <form onSubmit={submit} autoComplete="off" className="space-y-3">
          <h3 tabIndex={-1} className="text-sm font-semibold text-slate-950">Update address</h3>
          <p>Use synthetic details for this sandbox. Check the proposal before you confirm.</p>
          <fieldset disabled={disabled || busy} className="grid gap-2 sm:grid-cols-2">
            {fields.map(({ name, label, max }) => (
              <label key={name} className="flex min-w-0 flex-col gap-1">
                {label}
                <input required maxLength={max} value={form[name]} autoComplete="off" spellCheck={false}
                  inputMode={name === 'pincode' ? 'numeric' : undefined} className="ops-field w-full"
                  onChange={(event) => setForm({ ...form, [name]: event.target.value })} />
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={disabled || busy} className="ops-primary">Check address</button>
            <button type="button" disabled={busy} className="ops-link px-2" onClick={() => { setForm(null); setError(null); }}>
              Cancel
            </button>
          </div>
        </form>
      ) : review ? (
        <div className="space-y-3">
          <h3 tabIndex={-1} className="text-sm font-semibold text-slate-950">Review proposed address</h3>
          <p>The pincode passed the serviceability check. Confirm only if these details are correct.</p>
          <dl className="grid gap-2 sm:grid-cols-2">
            {fields.map(({ name, label }) => <div key={name} className="min-w-0">
              <dt className="font-semibold text-slate-950">{label}</dt>
              <dd className="break-words">{review.address[name]}</dd>
            </div>)}
          </dl>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={disabled || busy} className="ops-primary" onClick={() => void call('confirm')}>Confirm address</button>
            <button type="button" disabled={disabled || busy} className="ops-link px-2" onClick={startEdit}>Edit address</button>
            <button type="button" disabled={busy} className="ops-link px-2" onClick={() => setView(null)}>Hide details</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={disabled || busy} className="ops-link p-1"
          onClick={() => pending ? void call('review') : startEdit()}>
          {pending ? 'Review address' : 'Update address'}
        </button>
      )}
      {busy && <p role="status" className="mt-2">Checking with the server…</p>}
      {error && <p role="alert" className="mt-2 font-medium text-rose-800">{error}</p>}
    </section>
  );
}
