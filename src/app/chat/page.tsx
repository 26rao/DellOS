'use client';

import { useSandboxCreate } from '@/lib/use-sandbox-create';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Info, MessageSquare, Plus, Send, WifiOff } from 'lucide-react';
import { ACTION_LABELS, LANG_LABELS, REASON_LABELS, STATUS_META } from '@/components/case-status';
import { CustomerAddressReview } from '@/components/customer-address-review';
import type { ConversationCase, Language } from '@/lib/types';
import { formatIst } from '@/lib/display-format';

type SafeCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;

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
  const [activeId, setActiveId] = useState<string | null>(null);
  const [caseSnapshot, setCaseSnapshot] = useState<SafeCase | null>(null);
  const selectedId = useRef<string | null>(null);
  const requestedLink = useRef(initialCaseId);
  const transcript = useRef<HTMLDivElement>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const input = activeId ? drafts[activeId] ?? '' : '';
  const [loadingList, setLoadingList] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [caseLoadError, setCaseLoadError] = useState<string | null>(null);
  const [retryRead, setRetryRead] = useState(0);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const sandboxCreate = useSandboxCreate();
  const [lastFailedText, setLastFailedText] = useState<string | null>(null);
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [lang, setLang] = useState<Language>('en');
  const [notice, setNotice] = useState<string | null>(null);
  const [showListOnMobile, setShowListOnMobile] = useState(!initialCaseId);
  const activeCase = caseSnapshot?.conversation_id === activeId ? caseSnapshot : null;
  const sending = sendingId !== null;

  const selectCase = useCallback((id: string | null) => {
    if (selectedId.current === id) return;
    selectedId.current = id;
    setActiveId(id);
    setNotice(null);
    setLastFailedText(null);
    setCaseLoadError(null);
  }, []);

  const acceptCase = useCallback((next: SafeCase) => {
    if (selectedId.current !== next.conversation_id) return;
    setCaseSnapshot((previous) =>
      previous?.conversation_id === next.conversation_id && previous.updated_at > next.updated_at
        ? previous
        : next,
    );
  }, []);

  const loadCases = useCallback(async () => {
    try {
      const res = await fetch('/api/cases', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { cases: SafeCase[] };
      const list = json.cases || [];
      setCases(list);
      setLoadError(null);
      const linked = requestedLink.current;
      requestedLink.current = null;
      if (linked) {
        if (list.some((c) => c.conversation_id === linked)) selectCase(linked);
        else {
          selectCase(null);
          setCaseLoadError('This case link is unavailable in this sandbox session.');
        }
        return;
      }
      if (!list.some((c) => c.conversation_id === selectedId.current)) {
        selectCase(list[0]?.conversation_id ?? null);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach server.');
    } finally {
      setLoadingList(false);
    }
  }, [selectCase]);

  const loadCase = useCallback(async (id: string, signal: AbortSignal) => {
    try {
      const res = await fetch(`/api/cases/${id}`, { cache: 'no-store', signal });
      if (!res.ok) throw new Error(res.status === 404 ? 'This case is unavailable in this browser.' : 'The conversation could not be loaded.');
      const json = (await res.json()) as { case: SafeCase };
      if (!signal.aborted && selectedId.current === id) {
        acceptCase(json.case);
        setCaseLoadError(null);
      }
    } catch (error) {
      if (!signal.aborted && selectedId.current === id) setCaseLoadError(error instanceof Error ? error.message : 'The conversation could not be loaded.');
    }
  }, [acceptCase]);

  useEffect(() => {
    void loadCases();
  }, [loadCases]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    void loadCase(activeId, controller.signal);
    return () => controller.abort();
  }, [activeId, loadCase, retryRead]);

  useEffect(() => {
    const log = transcript.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [activeCase?.conversation_id, activeCase?.messages.length, notice, showListOnMobile]);

  const sendMessage = async (textToSend?: string) => {
    const text = (textToSend ?? input).trim();
    const id = activeCase?.conversation_id;
    if (!text || !id || selectedId.current !== id || sending) return;
    setSendingId(id);
    setNotice(null);
    setLastFailedText(null);
    if (!textToSend) setDrafts((current) => ({ ...current, [id]: '' }));
    try {
      const res = await fetch(`/api/cases/${id}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const json = (await res.json()) as { case: SafeCase; messages: Array<{ text: string }>; error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to send message.');
      acceptCase(json.case);
      if (selectedId.current === id && json.messages.length === 0) {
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
      if (selectedId.current === id) {
        setLastFailedText(text);
        setNotice(e instanceof Error ? e.message : 'Could not send message.');
      }
      if (!textToSend) setDrafts((current) => ({ ...current, [id]: current[id] || text }));
    } finally {
      setSendingId(null);
    }
  };

  const createTestCase = async () => {
    const created = await sandboxCreate.create({ reason_code: reason, language: lang, customer_name: 'Test Customer' });
    if (!created) return;
    await loadCases();
    selectCase(created.conversation_id);
    acceptCase(created);
    setShowListOnMobile(false);
  };

  return (
    <main className="mx-auto flex h-dvh min-h-[26rem] max-w-6xl flex-col px-3 py-3 sm:px-6 sm:py-6 md:h-auto md:min-h-screen">
      {/* Honest disclosure header */}
      <div className="ops-surface mb-3 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-slate-950">Customer chat</h1>
          <p className="mt-0.5 flex items-start gap-1.5 text-xs text-slate-600">
            <Info className="mt-0.5 size-3.5 shrink-0 text-blue-700" aria-hidden="true" />
            <span>Sandbox simulation. Replies use the test TMS. WhatsApp delivery is disabled.</span>
          </p>
        </div>
        <Link href={activeCase ? `/?caseId=${activeCase.conversation_id}` : '/'} className="ops-link inline-flex items-center gap-1">
          <ArrowLeft className="h-3.5 w-3.5" /> Delivery exceptions
        </Link>
      </div>

      {loadError && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span>Unable to load cases ({loadError}).</span>
          <button type="button" className="ops-link ml-auto" onClick={() => void loadCases()}>Retry</button>
        </div>
      )}

      {/* Mobile list/chat toggle */}
      <div className="mb-3 flex shrink-0 gap-2 md:hidden">
        <button
          aria-pressed={showListOnMobile}
          onClick={() => setShowListOnMobile(true)}
          className={`flex-1 rounded-lg border py-1.5 text-xs font-medium ${
            showListOnMobile ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          Cases ({cases.length})
        </button>
        <button
          aria-pressed={!showListOnMobile}
          onClick={() => setShowListOnMobile(false)}
          className={`flex-1 rounded-lg border py-1.5 text-xs font-medium ${
            !showListOnMobile ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          Active chat
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-3 md:flex-none md:grid-cols-[minmax(220px,285px)_minmax(0,1fr)] md:grid-rows-none md:items-start md:gap-4">
        {/* Sidebar: cases + test case creation */}
        <aside aria-label="Sandbox conversations" className={`${showListOnMobile ? 'flex' : 'hidden'} ops-surface chat-panel min-w-0 flex-col gap-3 p-3 md:flex`}>
          <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs">
            <div className="font-semibold text-slate-800">Create test case (TMS sandbox)</div>
            <p className="text-slate-600">New cases use the mock TMS default brand, Wakefit.</p>
            <select value={reason} onChange={(e) => setReason(e.target.value)} disabled={sandboxCreate.creating || sandboxCreate.failure?.check} aria-label="Test case issue" className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
              {Object.entries(REASON_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <select value={lang} onChange={(e) => setLang(e.target.value as Language)} disabled={sandboxCreate.creating || sandboxCreate.failure?.check} aria-label="Test case language" className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">हिन्दी (Hindi)</option>
              <option value="ta">தமிழ் (Tamil)</option>
            </select>
            <button
              disabled={sandboxCreate.creating}
              onClick={() => void createTestCase()}
              className="ops-primary w-full"
            >
              <Plus className="h-3.5 w-3.5" /> {sandboxCreate.creating ? 'Creating test case…' : sandboxCreate.failure?.check ? 'Check previous attempt' : sandboxCreate.failure ? 'Retry creation' : 'Create test case'}
            </button>
            {sandboxCreate.creating && <p role="status" className="text-slate-600">Creating an isolated mock TMS case…</p>}
            {sandboxCreate.failure && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 leading-relaxed text-rose-900">{sandboxCreate.failure.text}</p>}
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto">
            <h2 className="px-1 pb-1 text-xs font-semibold text-slate-700">Conversations</h2>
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
                  aria-pressed={c.conversation_id === activeId}
                  onClick={() => {
                    selectCase(c.conversation_id);
                    setShowListOnMobile(false);
                  }}
                  className={`w-full rounded-xl border px-3 py-2.5 text-left text-xs transition focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    c.conversation_id === activeId
                      ? 'border-blue-300 bg-blue-50'
                      : 'border-slate-100 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-medium text-slate-900">
                    <code className="font-mono text-[11px]">{c.awb}</code>
                    <span className="text-[11px] text-slate-600">{LANG_LABELS[c.language] ?? c.language}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                    {c.brand} · {REASON_LABELS[c.reason_code] || c.reason_code}
                  </div>
                  <span className={`mt-1 inline-flex rounded-full border px-1.5 py-0.5 text-[10px] ${(STATUS_META[c.status] ?? STATUS_META.OPEN).cls}`}>
                    {(STATUS_META[c.status] ?? STATUS_META.OPEN).label}
                  </span>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* WhatsApp-style chat frame */}
        <section aria-label="Simulated customer chat" aria-busy={Boolean(activeId && !activeCase && !caseLoadError)} className={`${showListOnMobile ? 'hidden' : 'flex'} ops-surface chat-panel min-w-0 flex-col overflow-hidden md:flex`}>
          <div className="dellos-navy-surface flex shrink-0 items-center justify-between px-4 py-3 text-white">
            <div className="flex min-w-0 items-center gap-3">
              <div className="ops-brand-mark shrink-0">
                D
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-sm font-semibold">
                  <span>Dellivery Support</span>
                </div>
                {activeCase ? (
                  <div className="text-[11px] text-teal-100/90">
                    <div className="truncate">{activeCase.awb} · {activeCase.brand}</div>
                    <div>{(STATUS_META[activeCase.status] ?? STATUS_META.OPEN).label}</div>
                  </div>
                ) : <div className="text-[11px] text-blue-100">{caseLoadError ? 'Conversation unavailable' : activeId ? 'Loading conversation…' : 'Select or create a test case'}</div>}
              </div>
            </div>
            <span className="shrink-0 rounded-full border border-amber-400/30 bg-amber-400/15 px-2.5 py-0.5 text-[10px] font-semibold text-amber-200">
              Simulated
            </span>
          </div>

          <div ref={transcript} role="log" aria-label="Conversation messages" className="chat-wallpaper min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5 sm:p-4">
            {!activeCase ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl bg-white/80 p-6 text-center text-xs text-slate-600">
                <MessageSquare className="h-7 w-7 text-slate-300" />
                {caseLoadError ? (
                  <>
                    <p role="alert">{caseLoadError}</p>
                    {activeId && <button type="button" className="ops-link" onClick={() => { setCaseLoadError(null); setRetryRead((attempt) => attempt + 1); }}>Retry conversation</button>}
                  </>
                ) : <p>{activeId ? 'Loading conversation…' : 'Select a case or create a sandbox case to start a chat.'}</p>}
                {!activeId && <button type="button" onClick={() => setShowListOnMobile(true)} className="ops-link md:hidden">Open case list</button>}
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
                          ? 'rounded-tr-none border border-blue-100 bg-blue-100 text-slate-900'
                          : m.role === 'operator'
                            ? 'rounded-tl-none border border-amber-200 bg-amber-50 text-amber-950'
                            : 'rounded-tl-none bg-white text-slate-900'
                      }`}
                    >
                      {m.role === 'operator' && (
                        <div className="mb-0.5 text-[9px] font-bold uppercase text-amber-800">Operations agent</div>
                      )}
                      <p className="whitespace-pre-wrap break-words">{m.text}</p>
                      <div className="mt-1 text-right text-[9px] tabular-nums text-slate-500">
                        {formatIst(m.at, true)}
                      </div>
                    </div>
                  </div>
                ))}
                {sendingId === activeId && (
                  <div role="status" className="mx-auto w-fit rounded-full bg-white/90 px-3 py-1 text-[10px] font-medium text-slate-600 shadow-xs">
                    Sending message…
                  </div>
                )}
                {activeCase.last_write_outcome?.status === 'confirmed' && (
                  <div className="mx-auto w-fit rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1 text-[10px] font-medium text-emerald-900 shadow-xs">
                    TMS confirmed · {ACTION_LABELS[activeCase.last_write_outcome.action] || 'Shipment update'}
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
                {!activeCase.opted_out && !activeCase.human_takeover && (
                  <CustomerAddressReview key={activeCase.conversation_id} caseRecord={activeCase} disabled={sending}
                    onRefresh={() => setRetryRead((current) => current + 1)}
                    onUpdate={(next) => {
                      acceptCase(next);
                      if (selectedId.current === next.conversation_id) setNotice(null);
                      void loadCases();
                    }} />
                )}
              </>
            )}
          </div>

          {activeCase && (
            <div aria-label="Quick replies" className="chat-quick-replies flex shrink-0 gap-1.5 overflow-x-auto border-t border-slate-200 bg-slate-50 px-3 py-2 md:flex-wrap">
              {QUICK_REPLIES.map((chip) => (
                <button
                  key={chip.label}
                  disabled={sending}
                  onClick={() => void sendMessage(chip.text)}
                  className="shrink-0 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex shrink-0 items-center gap-2 border-t border-slate-200 bg-white p-2.5">
            <input
              value={input}
              onChange={(e) => {
                const value = e.target.value;
                if (activeId) setDrafts((current) => ({ ...current, [activeId]: value }));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void sendMessage();
              }}
              disabled={!activeCase || sending}
              aria-label="Customer message"
              placeholder="Reply in English, Hinglish, हिन्दी or தமிழ்..."
              className="ops-field min-w-0 flex-1 disabled:opacity-50"
            />
            <button
              disabled={!activeCase || !input.trim() || sending}
              onClick={() => void sendMessage()}
              className="ops-primary size-9 shrink-0"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}

export default function CustomerChatPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500">Loading chat…</div>}>
      <ChatContent />
    </Suspense>
  );
}
