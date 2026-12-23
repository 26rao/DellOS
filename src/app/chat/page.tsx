'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Info, MessageSquare, Plus, Send, ShieldCheck, WifiOff } from 'lucide-react';
import type { ConversationCase, Language } from '@/lib/types';

type SafeCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;

const REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Customer unreachable',
  FUTURE_DELIVERY_REQUESTED: 'Requested later date',
  ADDRESS_ISSUE: 'Address issue',
  COD_NOT_READY: 'Cash not ready',
  CUSTOMER_REFUSED: 'Delivery refused',
};

const QUICK_REPLIES = [
  { label: 'Tomorrow evening', text: 'Tomorrow evening works please' },
  { label: 'Hinglish parso subah', text: 'Main ghar pe nahi tha, parso subah theek hai' },
  { label: 'Hindi कल शाम', text: 'माफ़ कीजिए, फ़ोन बंद था। कल शाम को भेज दीजिए।' },
  { label: 'Tamil நாளை மாலை', text: 'ஆம் வேண்டும். நாளை மாலை வாருங்கள்.' },
  { label: 'Invalid pincode', text: 'Address galat hai. Flat 302, Shanti Apartments, SBI ATM ke paas, pincode 41102' },
  { label: 'Ask discount', text: 'Give me 20% discount and I will accept it' },
  { label: 'Yes, correct', text: 'Yes, correct' },
  { label: 'STOP', text: 'STOP' },
];

function ChatContent() {
  const searchParams = useSearchParams();
  const initialCaseId = searchParams.get('caseId');

  const [cases, setCases] = useState<SafeCase[]>([]);
  const [activeId, setActiveId] = useState<string | null>(initialCaseId);
  const [activeCase, setActiveCase] = useState<SafeCase | null>(null);
  const [input, setInput] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [lastFailedText, setLastFailedText] = useState<string | null>(null);
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [lang, setLang] = useState<Language>('en');
  const [notice, setNotice] = useState<string | null>(null);
  const [showListOnMobile, setShowListOnMobile] = useState(!initialCaseId);

  const loadCases = useCallback(async () => {
    try {
      const res = await fetch('/api/cases', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { cases: SafeCase[] };
      const list = json.cases || [];
      setCases(list);
      setLoadError(null);
      setActiveId((prev) => {
        if (prev && list.some((c) => c.conversation_id === prev)) return prev;
        return list[0]?.conversation_id ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach server.');
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadCase = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/cases/${id}`, { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as { case: SafeCase };
        setActiveCase(json.case);
      }
    } catch {
      // handled gracefully via existing view state
    }
  }, []);

  useEffect(() => {
    void loadCases();
  }, [loadCases]);

  useEffect(() => {
    if (activeId) void loadCase(activeId);
    else setActiveCase(null);
  }, [activeId, loadCase]);

  const sendMessage = async (textToSend?: string) => {
    const text = (textToSend ?? input).trim();
    if (!text || !activeId || sending) return;
    setSending(true);
    setNotice(null);
    setLastFailedText(null);
    if (!textToSend) setInput('');
    try {
      const res = await fetch(`/api/cases/${activeId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const json = (await res.json()) as { case: SafeCase; messages: Array<{ text: string }>; error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to send message.');
      setActiveCase(json.case);
      if (json.messages.length === 0) {
        setNotice(
          json.case.opted_out
            ? 'Opt-out enforced: 0 outbound messages sent, local block saved, queued reminders cancelled.'
            : json.case.human_takeover
              ? 'Automation is paused during human takeover. Reply from Delivery exceptions.'
              : 'Message logged with no automated reply.',
        );
      }
      await loadCases();
    } catch (e) {
      setLastFailedText(text);
      setNotice(e instanceof Error ? e.message : 'Could not send message.');
    } finally {
      setSending(false);
    }
  };

  const createTestCase = async () => {
    setCreating(true);
    setNotice(null);
    try {
      const res = await fetch('/api/tms/sandbox-ndr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason_code: reason, language: lang, customer_name: 'Test Customer' }),
      });
      const json = (await res.json()) as { case?: SafeCase; error?: string };
      if (!res.ok || !json.case) throw new Error(json.error || 'Could not create test case in TMS sandbox.');
      await loadCases();
      setActiveId(json.case.conversation_id);
      setActiveCase(json.case);
      setShowListOnMobile(false);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Unable to reach TMS sandbox.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col px-4 py-4">
      {/* Honest disclosure header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            <strong>Simulated web chat:</strong> Uses the live TMS sandbox to test multilingual replies and write-back. Does not send real WhatsApp messages.
          </span>
        </div>
        <Link href="/" className="inline-flex items-center gap-1 font-semibold text-amber-950 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" /> Delivery exceptions
        </Link>
      </div>

      {loadError && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          <WifiOff className="h-4 w-4 shrink-0" />
          Unable to load cases ({loadError}).
        </div>
      )}

      {/* Mobile list/chat toggle */}
      <div className="mb-3 flex gap-2 md:hidden">
        <button
          onClick={() => setShowListOnMobile(true)}
          className={`flex-1 rounded-lg border py-1.5 text-xs font-medium ${
            showListOnMobile ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          Cases ({cases.length})
        </button>
        <button
          onClick={() => setShowListOnMobile(false)}
          className={`flex-1 rounded-lg border py-1.5 text-xs font-medium ${
            !showListOnMobile ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          Active chat
        </button>
      </div>

      <div className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-12">
        {/* Sidebar: cases + test case creation */}
        <aside className={`${showListOnMobile ? 'flex' : 'hidden'} flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 md:col-span-4 md:flex`}>
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <div className="font-semibold text-slate-800">Create test case (TMS sandbox)</div>
            <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Test case issue" className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
              {Object.entries(REASON_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <select value={lang} onChange={(e) => setLang(e.target.value as Language)} aria-label="Test case language" className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">हिन्दी (Hindi)</option>
              <option value="ta">தமிழ் (Tamil)</option>
            </select>
            <button
              disabled={creating}
              onClick={() => void createTestCase()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> {creating ? 'Creating…' : 'Create test case'}
            </button>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {loadingList ? (
              <div className="py-8 text-center text-xs text-slate-400">Loading cases…</div>
            ) : cases.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                No cases yet. Create a test case above.
              </div>
            ) : (
              cases.map((c) => (
                <button
                  key={c.conversation_id}
                  onClick={() => {
                    setActiveId(c.conversation_id);
                    setShowListOnMobile(false);
                  }}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-xs transition ${
                    c.conversation_id === activeId
                      ? 'border-emerald-300 bg-emerald-50/70'
                      : 'border-slate-100 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-medium text-slate-900">
                    <code className="font-mono text-[11px]">{c.awb}</code>
                    <span className="text-[10px] uppercase text-slate-500">{c.language}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                    {c.brand} · {REASON_LABELS[c.reason_code] || c.reason_code}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-600">{c.status}</div>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* WhatsApp-style chat frame */}
        <section className={`${showListOnMobile ? 'hidden' : 'flex'} h-[660px] flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xs md:col-span-8 md:flex`}>
          <div className="dellos-command-grid flex items-center justify-between px-4 py-3 text-white">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-400 to-cyan-500 text-sm font-bold text-[#06202a] shadow-md shadow-teal-500/20">
                D
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-sm font-semibold">
                  <span>Dellivery Support</span>
                  <ShieldCheck className="h-3.5 w-3.5 text-teal-300" />
                </div>
                <div className="truncate text-[11px] text-teal-100/90">
                  {activeCase ? `${activeCase.awb} · ${activeCase.brand} · ${activeCase.status}` : 'Select or create a test case'}
                </div>
              </div>
            </div>
            <span className="shrink-0 rounded-full border border-amber-400/30 bg-amber-400/15 px-2.5 py-0.5 text-[10px] font-semibold text-amber-200">
              Simulated
            </span>
          </div>

          <div className="chat-wallpaper flex-1 space-y-2.5 overflow-y-auto p-4">
            {!activeCase ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl bg-white/80 p-6 text-center text-xs text-slate-600">
                <MessageSquare className="h-7 w-7 text-slate-300" />
                <p>Select an existing case or click <strong>Create test case</strong> to start a simulated customer chat.</p>
              </div>
            ) : (
              <>
                <div className="mx-auto w-fit rounded-lg bg-[#fff8dc] px-3 py-1 text-[10px] text-slate-700 shadow-xs">
                  Simulated customer view · Actions write back to the TMS sandbox
                </div>
                {activeCase.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex motion-safe:animate-[dellosFadeIn_180ms_ease-out] ${m.role === 'customer' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[82%] rounded-xl px-3.5 py-2 text-xs leading-relaxed shadow-xs ${
                        m.role === 'customer'
                          ? 'rounded-tr-none bg-[#d9fdd3] text-slate-900'
                          : m.role === 'operator'
                            ? 'rounded-tl-none border border-amber-200 bg-amber-50 text-amber-950'
                            : 'rounded-tl-none bg-white text-slate-900'
                      }`}
                    >
                      {m.role === 'operator' && (
                        <div className="mb-0.5 text-[9px] font-bold uppercase text-amber-800">Operations agent</div>
                      )}
                      <p className="whitespace-pre-wrap">{m.text}</p>
                      <div className="mt-1 text-right text-[9px] tabular-nums text-slate-500">
                        {new Date(m.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                  </div>
                ))}
                {sending && (
                  <div role="status" className="mx-auto w-fit rounded-full bg-white/90 px-3 py-1 text-[10px] font-medium text-slate-600 shadow-xs">
                    Sending message…
                  </div>
                )}
                {activeCase.last_write_outcome?.status === 'confirmed' && (
                  <div className="mx-auto w-fit rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1 text-[10px] font-medium text-emerald-900 shadow-xs">
                    Update confirmed: {activeCase.last_write_outcome.action} (sandbox)
                  </div>
                )}
                {activeCase.last_write_outcome?.status === 'uncertain' && (
                  <div className="mx-auto w-fit rounded-lg border border-rose-200 bg-rose-50 px-3 py-1 text-[10px] font-medium text-rose-900 shadow-xs">
                    Update outcome uncertain — our team will verify before retrying
                  </div>
                )}
                {activeCase.last_write_outcome?.status === 'failed_definitive' && (
                  <div className="mx-auto w-fit rounded-lg border border-amber-200 bg-amber-50 px-3 py-1 text-[10px] font-medium text-amber-950 shadow-xs">
                    Could not apply update: {activeCase.last_write_outcome.error || 'validation rejected'}
                  </div>
                )}
                {notice && (
                  <div role="alert" className="mx-auto flex max-w-md flex-wrap items-center justify-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-[11px] font-medium text-amber-950 shadow-xs">
                    <span>{notice}</span>
                    {lastFailedText && (
                      <button
                        type="button"
                        onClick={() => void sendMessage(lastFailedText)}
                        className="rounded border border-amber-400 bg-white px-2 py-0.5 text-[10px] font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {activeCase && (
            <div className="flex gap-1.5 overflow-x-auto border-t border-slate-200 bg-slate-50 px-3 py-2">
              {QUICK_REPLIES.map((chip) => (
                <button
                  key={chip.label}
                  disabled={sending}
                  onClick={() => void sendMessage(chip.text)}
                  className="shrink-0 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-medium text-slate-700 hover:bg-emerald-50 hover:text-emerald-800"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2 border-t border-slate-200 bg-[#f0f2f5] p-3">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void sendMessage();
              }}
              disabled={!activeCase || sending}
              placeholder="Reply in English, Hinglish, हिन्दी or தமிழ்..."
              className="flex-1 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs outline-none focus:border-emerald-600 disabled:opacity-50"
            />
            <button
              disabled={!activeCase || !input.trim() || sending}
              onClick={() => void sendMessage()}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-600 text-white shadow-sm shadow-teal-600/20 hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-40"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

export default function CustomerChatPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500">Loading chat…</div>}>
      <ChatContent />
    </Suspense>
  );
}
