'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Info, Plus, Send, ShieldCheck } from 'lucide-react';
import type { ConversationCase, Language } from '@/lib/types';

type SafeCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;

const QUICK_CHIPS = [
  { label: 'Tomorrow evening', text: 'Tomorrow evening works please' },
  { label: 'Hinglish parso subah', text: 'Main ghar pe nahi tha, parso subah theek hai' },
  { label: 'Hindi कल शाम', text: 'माफ़ कीजिए, फ़ोन बंद था। कल शाम को भेज दीजिए।' },
  { label: 'Tamil நாளை மாலை', text: 'ஆம் வேண்டும். நாளை மாலை வாருங்கள்.' },
  { label: 'Bad pincode 41102', text: 'Address galat hai. Flat 302, Shanti Apartments, SBI ATM ke paas, pincode 41102' },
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
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [lang, setLang] = useState<Language>('en');
  const [notice, setNotice] = useState<string | null>(null);

  const loadCases = useCallback(async () => {
    const res = await fetch('/api/cases', { cache: 'no-store' });
    const json = (await res.json()) as { cases: SafeCase[] };
    const list = json.cases || [];
    setCases(list);
    setActiveId((prev) => {
      if (prev && list.some((c) => c.conversation_id === prev)) return prev;
      return list[0]?.conversation_id ?? null;
    });
  }, []);

  const loadCase = useCallback(async (id: string) => {
    const res = await fetch(`/api/cases/${id}`, { cache: 'no-store' });
    if (res.ok) {
      const json = (await res.json()) as { case: SafeCase };
      setActiveCase(json.case);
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
    if (!textToSend) setInput('');
    try {
      const res = await fetch(`/api/cases/${activeId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const json = (await res.json()) as { case: SafeCase; messages: Array<{ text: string }>; error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to send');
      setActiveCase(json.case);
      if (json.messages.length === 0) {
        setNotice(
          json.case.opted_out
            ? 'Strict STOP policy: 0 outbound messages sent, local block saved, queued reminders cancelled.'
            : json.case.human_takeover
              ? 'Automation is paused (human takeover active). Reply from the Ops Console.'
              : 'Message logged with 0 automated replies.',
        );
      }
      await loadCases();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Error');
    } finally {
      setSending(false);
    }
  };

  const createFreshNdr = async () => {
    setCreating(true);
    setNotice(null);
    try {
      const res = await fetch('/api/tms/sandbox-ndr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason_code: reason, language: lang, customer_name: 'Web Chat Customer' }),
      });
      const json = (await res.json()) as { case?: SafeCase; error?: string };
      if (!res.ok || !json.case) throw new Error(json.error || 'Failed');
      await loadCases();
      setActiveId(json.case.conversation_id);
      setActiveCase(json.case);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Failed to create sandbox NDR');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-5xl flex-col px-4 py-4">
      {/* Honest simulation disclosure */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0" />
          <span>
            <strong>Web Chat Simulation:</strong> WhatsApp-style interface backed by the live TMS sandbox. No real WhatsApp messages are transmitted.
          </span>
        </div>
        <Link href="/" className="inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Ops Console
        </Link>
      </div>

      <div className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-12">
        {/* Sidebar: choose or create conversation */}
        <aside className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3 md:col-span-4">
          <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-xs">
            <div className="font-semibold text-slate-800">Start live sandbox NDR</div>
            <select value={reason} onChange={(e) => setReason(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5">
              <option value="CUSTOMER_NOT_REACHABLE">CUSTOMER_NOT_REACHABLE</option>
              <option value="FUTURE_DELIVERY_REQUESTED">FUTURE_DELIVERY_REQUESTED</option>
              <option value="ADDRESS_ISSUE">ADDRESS_ISSUE</option>
              <option value="COD_NOT_READY">COD_NOT_READY</option>
              <option value="CUSTOMER_REFUSED">CUSTOMER_REFUSED</option>
            </select>
            <select value={lang} onChange={(e) => setLang(e.target.value as Language)} className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5">
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="ta">Tamil (தமிழ்)</option>
            </select>
            <button
              disabled={creating}
              onClick={() => void createFreshNdr()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 py-1.5 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> {creating ? 'Creating...' : 'New Chat Session'}
            </button>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {cases.map((c) => (
              <button
                key={c.conversation_id}
                onClick={() => setActiveId(c.conversation_id)}
                className={`w-full rounded-xl border px-3 py-2 text-left text-xs transition ${
                  c.conversation_id === activeId
                    ? 'border-emerald-300 bg-emerald-50/70'
                    : 'border-slate-100 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between font-semibold text-slate-900">
                  <span className="truncate">{c.brand}</span>
                  <span className="text-[10px] text-slate-500">{c.language}</span>
                </div>
                <code className="block font-mono text-[10px] text-slate-500">{c.awb}</code>
                <div className="mt-0.5 text-[10px] text-slate-600">{c.status}</div>
              </button>
            ))}
          </div>
        </aside>

        {/* Phone-style WhatsApp chat frame */}
        <section className="flex h-[680px] flex-col overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm md:col-span-8">
          <div className="flex items-center justify-between bg-[#075e54] px-4 py-3 text-white">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-400/25 font-bold">
                D
              </div>
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold">
                  Dellivery Support <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
                </div>
                <div className="text-[11px] text-emerald-100">
                  {activeCase ? `${activeCase.brand} · ${activeCase.awb} · ${activeCase.status}` : 'Select or create a session'}
                </div>
              </div>
            </div>
            <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-medium">Simulated</span>
          </div>

          <div className="chat-wallpaper flex-1 space-y-2.5 overflow-y-auto p-4">
            {!activeCase ? (
              <div className="flex h-full items-center justify-center rounded-xl bg-white/70 p-6 text-center text-xs text-slate-600">
                Click <strong>New Chat Session</strong> on the left to start a real sandbox NDR conversation.
              </div>
            ) : (
              <>
                <div className="mx-auto w-fit rounded-lg bg-[#fff8dc] px-3 py-1 text-[10px] text-slate-700 shadow-sm">
                  Simulated customer channel · End-to-end TMS sync active
                </div>
                {activeCase.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex ${m.role === 'customer' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[82%] rounded-xl px-3.5 py-2 text-xs leading-relaxed shadow-sm ${
                        m.role === 'customer'
                          ? 'rounded-tr-none bg-[#d9fdd3] text-slate-900'
                          : m.role === 'operator'
                            ? 'rounded-tl-none border border-amber-200 bg-amber-50 text-amber-950'
                            : 'rounded-tl-none bg-white text-slate-900'
                      }`}
                    >
                      {m.role === 'operator' && (
                        <div className="mb-0.5 text-[9px] font-bold uppercase text-amber-700">Human Ops Agent</div>
                      )}
                      <p className="whitespace-pre-wrap">{m.text}</p>
                      <div className="mt-1 text-right text-[9px] text-slate-500">
                        {new Date(m.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                  </div>
                ))}
                {notice && (
                  <div className="mx-auto max-w-md rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-[11px] font-medium text-amber-900 shadow-sm">
                    {notice}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Quick test chips */}
          {activeCase && (
            <div className="flex gap-1.5 overflow-x-auto border-t border-slate-200 bg-slate-50 px-3 py-2">
              {QUICK_CHIPS.map((chip) => (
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

          {/* Input */}
          <div className="flex items-center gap-2 border-t border-slate-200 bg-[#f0f2f5] p-3">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void sendMessage();
              }}
              disabled={!activeCase || sending}
              placeholder="Type a message in English, Hinglish, हिन्दी or தமிழ்..."
              className="flex-1 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs outline-none focus:border-emerald-500 disabled:opacity-50"
            />
            <button
              disabled={!activeCase || !input.trim() || sending}
              onClick={() => void sendMessage()}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#075e54] text-white hover:bg-[#064e46] disabled:opacity-40"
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
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500">Loading chat...</div>}>
      <ChatContent />
    </Suspense>
  );
}
