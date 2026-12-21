'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Bell,
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  Hand,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import type { BrandConfig, ConversationCase, Language, OpsMetrics } from '@/lib/types';

type SafeCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;

const REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Not Reachable',
  FUTURE_DELIVERY_REQUESTED: 'Future Delivery',
  ADDRESS_ISSUE: 'Address Issue',
  COD_NOT_READY: 'COD Not Ready',
  CUSTOMER_REFUSED: 'Refused',
};

const LANG_LABELS: Record<string, string> = {
  en: 'EN',
  hinglish: 'Hinglish',
  hi: 'हिन्दी',
  ta: 'தமிழ்',
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  OPEN: { label: 'Open', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  AWAITING_CUSTOMER: { label: 'Awaiting Reply', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  AWAITING_CONFIRMATION: { label: 'Confirming', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  REMINDER_SENT: { label: 'Reminder Sent (1/1)', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  RESOLVED_REATTEMPT: { label: 'TMS: Re-attempt', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  RESOLVED_ADDRESS: { label: 'TMS: Address Updated', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  RESOLVED_PREPAID: { label: 'TMS: Prepaid Link', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  RESOLVED_RTO: { label: 'TMS: RTO Confirmed', cls: 'bg-purple-50 text-purple-700 border-purple-200' },
  OPTED_OUT: { label: 'Opted Out (STOP)', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  CLOSED_POLITELY: { label: 'Closed Politely', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
  NEEDS_ATTENTION: { label: 'Needs Attention', cls: 'bg-amber-100 text-amber-900 border-amber-300' },
  HANDED_TO_OPS: { label: 'Handed to Ops', cls: 'bg-orange-100 text-orange-900 border-orange-300' },
  ACTION_UNCERTAIN: { label: 'Uncertain Write', cls: 'bg-rose-100 text-rose-800 border-rose-300' },
};

function formatSlaCountdown(slaDueIso: string, resolved: boolean, nowMs: number) {
  if (resolved) return { text: 'Done', urgent: false };
  const diffSec = Math.round((Date.parse(slaDueIso) - nowMs) / 1000);
  if (diffSec <= 0) {
    const overdueMin = Math.max(1, Math.floor(Math.abs(diffSec) / 60));
    return { text: `SLA -${overdueMin}m`, urgent: true };
  }
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return { text: `${m}m ${String(s).padStart(2, '0')}s`, urgent: m < 5 };
}

function fmtTime(iso: string) {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export default function OpsConsolePage() {
  const [cases, setCases] = useState<SafeCase[]>([]);
  const [metrics, setMetrics] = useState<(OpsMetrics & { storage_backend?: string }) | null>(null);
  const [brands, setBrands] = useState<BrandConfig[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'chat' | 'timeline' | 'details'>('chat');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Filters
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [reasonFilter, setReasonFilter] = useState('');
  const [langFilter, setLangFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);

  // Composer / modals
  const [operatorText, setOperatorText] = useState('');
  const [showBrandModal, setShowBrandModal] = useState(false);
  const [showNewNdrModal, setShowNewNdrModal] = useState(false);
  const [newNdrReason, setNewNdrReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [newNdrLang, setNewNdrLang] = useState<Language>('en');
  const [newNdrName, setNewNdrName] = useState('Aarav Mehta');
  const [pollApiKey, setPollApiKey] = useState('');
  const [showPollModal, setShowPollModal] = useState(false);

  const notify = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 4000);
  };

  const fetchAll = useCallback(async () => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (statusFilter) params.set('status', statusFilter);
    if (reasonFilter) params.set('reason', reasonFilter);
    if (langFilter) params.set('language', langFilter);
    if (brandFilter) params.set('brand', brandFilter);
    if (attentionOnly) params.set('attention', 'true');

    try {
      const [cRes, mRes] = await Promise.all([
        fetch(`/api/cases?${params.toString()}`, { cache: 'no-store' }),
        fetch('/api/metrics', { cache: 'no-store' }),
      ]);
      const cJson = (await cRes.json()) as { cases: SafeCase[] };
      const mJson = (await mRes.json()) as OpsMetrics & { storage_backend?: string };
      setCases(cJson.cases || []);
      setMetrics(mJson);
      setSelectedId((prev) => {
        if (prev && cJson.cases.some((x) => x.conversation_id === prev)) return prev;
        return cJson.cases[0]?.conversation_id ?? null;
      });
    } catch {
      notify('err', 'Failed to refresh cases or metrics.');
    } finally {
      setLoading(false);
    }
  }, [q, statusFilter, reasonFilter, langFilter, brandFilter, attentionOnly]);

  const fetchBrands = useCallback(async () => {
    const res = await fetch('/api/brands', { cache: 'no-store' });
    const json = (await res.json()) as { brands: BrandConfig[] };
    setBrands(json.brands || []);
  }, []);

  useEffect(() => {
    void fetchAll();
    const poll = setInterval(() => void fetchAll(), 10_000);
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [fetchAll]);

  const selected = useMemo(
    () => cases.find((c) => c.conversation_id === selectedId) ?? null,
    [cases, selectedId],
  );

  const handleTakeoverToggle = async (takeover: boolean) => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${selected.conversation_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: takeover ? 'takeover' : 'release',
          operator_name: 'Gurugram NDR Desk',
        }),
      });
      if (!res.ok) throw new Error('Failed to update takeover state');
      notify('ok', takeover ? 'Automation paused — you control this chat.' : 'Automation resumed.');
      await fetchAll();
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Error');
    } finally {
      setBusy(false);
    }
  };

  const handleSendOperator = async () => {
    if (!selected || !operatorText.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${selected.conversation_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'operator_message',
          operator_name: 'Gurugram NDR Desk',
          text: operatorText.trim(),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to send');
      setOperatorText('');
      notify('ok', 'Manual reply sent (web chat simulation).');
      await fetchAll();
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Error');
    } finally {
      setBusy(false);
    }
  };

  const handleReminder = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${selected.conversation_id}/reminder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = (await res.json()) as { action?: string; reason?: string };
      if (data.action === 'sent_reminder') notify('ok', 'Single allowed reminder sent (1/1).');
      else if (data.action === 'handed_to_ops') notify('ok', 'Max reminder reached — handed to ops.');
      else notify('err', `Skipped: ${data.reason || 'not eligible'}`);
      await fetchAll();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSandboxNdr = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/tms/sandbox-ndr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason_code: newNdrReason,
          language: newNdrLang,
          customer_name: newNdrName.trim() || 'Demo Customer',
        }),
      });
      const data = (await res.json()) as { case?: SafeCase; error?: string };
      if (!res.ok || !data.case) throw new Error(data.error || 'Failed to create sandbox NDR');
      setShowNewNdrModal(false);
      await fetchAll();
      setSelectedId(data.case.conversation_id);
      notify('ok', `Created live sandbox NDR ${data.case.awb}`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePollTms = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/tms/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: pollApiKey.trim() || undefined, max_pages: 1, per_page: 10 }),
      });
      const data = (await res.json()) as { fetched?: number; created?: number; deduplicated?: number; error?: string };
      if (!res.ok) throw new Error(data.error || 'Poll failed');
      setShowPollModal(false);
      await fetchAll();
      notify('ok', `Polled ${data.fetched}: ${data.created} new, ${data.deduplicated} deduped.`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Poll failed');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateBrand = async (cfg: BrandConfig) => {
    setBusy(true);
    try {
      const res = await fetch('/api/brands', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      if (!res.ok) throw new Error('Failed to save brand config');
      await fetchBrands();
      notify('ok', `Saved config for ${cfg.brand}`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const uniqueBrands = useMemo(
    () => [...new Set(cases.map((c) => c.brand))].sort(),
    [cases],
  );

  return (
    <div className="flex min-h-screen flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-sm">
              <Sparkles className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-slate-900">DellOS | NDR Rescue</h1>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                  Ops Console
                </span>
                <span className="hidden rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 sm:inline-flex">
                  Simulated Web Chat Channel
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Store: <code className="font-mono">{metrics?.storage_backend || 'loading'}</code> · TMS rate limit: 30 req/min/key · Strict STOP policy enabled
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => {
                void fetchBrands();
                setShowBrandModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Settings2 className="h-3.5 w-3.5" /> Brands
            </button>
            <button
              onClick={() => setShowPollModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Poll TMS
            </button>
            <button
              onClick={() => setShowNewNdrModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
            >
              + Sandbox NDR
            </button>
            <Link
              href={selected ? `/chat?caseId=${selected.conversation_id}` : '/chat'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
            >
              <MessageSquare className="h-3.5 w-3.5" /> Customer Chat
            </Link>
          </div>
        </div>
      </header>

      {toast && (
        <div
          className={`fixed right-4 top-16 z-50 rounded-lg border px-3.5 py-2 text-xs font-medium shadow-md ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {toast.text}
        </div>
      )}

      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-4 px-4 py-4">
        {/* Metrics Strip */}
        <section className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          <MetricCard
            label="Contacted"
            value={metrics ? `${metrics.contacted_count}/${metrics.total_cases}` : '—'}
            sub={metrics?.contacted_pct !== null && metrics ? `${metrics.contacted_pct}% reach (target >65%)` : 'No cases yet'}
            icon={<Send className="h-4 w-4 text-sky-600" />}
          />
          <MetricCard
            label="Resolved"
            value={metrics ? `${metrics.resolved_count}` : '—'}
            sub={metrics?.resolved_pct !== null && metrics ? `${metrics.resolved_pct}% terminal state` : 'No cases yet'}
            icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}
          />
          <MetricCard
            label="TMS Confirmed"
            value={metrics ? `${metrics.tms_confirmed_count}` : '—'}
            sub={
              metrics
                ? `Re:${metrics.tms_confirmed_breakdown.reattempt} Ad:${metrics.tms_confirmed_breakdown.address_update} Pr:${metrics.tms_confirmed_breakdown.prepaid} RTO:${metrics.tms_confirmed_breakdown.rto}`
                : '—'
            }
            icon={<ShieldCheck className="h-4 w-4 text-emerald-700" />}
          />
          <MetricCard
            label="Rescued %"
            value={metrics?.delivery_data_available ? `${metrics.rescued_pct}%` : 'Unavailable'}
            sub={
              metrics?.delivery_data_available
                ? 'Actual POD delivered'
                : 'No final delivery feed in sandbox'
            }
            icon={<AlertTriangle className="h-4 w-4 text-slate-500" />}
            muted={!metrics?.delivery_data_available}
          />
          <MetricCard
            label="Median Resolve"
            value={
              metrics?.median_time_to_resolve_minutes !== null && metrics
                ? `${metrics.median_time_to_resolve_minutes}m`
                : '—'
            }
            sub="Target: < 120 min"
            icon={<Clock className="h-4 w-4 text-indigo-600" />}
          />
          <MetricCard
            label="Needs Attention"
            value={metrics ? `${metrics.needs_attention_count}` : '—'}
            sub={
              metrics
                ? `${metrics.action_uncertain_count} uncertain · ₹${metrics.cost_per_tms_resolved_inr ?? '—'}/resolved`
                : '—'
            }
            icon={<ShieldAlert className="h-4 w-4 text-amber-600" />}
            highlight={(metrics?.needs_attention_count ?? 0) > 0}
          />
        </section>

        {/* Honest Metric Definition Banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[11px] text-slate-600">
          <span>
            <strong className="text-slate-800">Metric honesty:</strong> TMS-confirmed writes (API HTTP 200 / reconciled) are separated from actual delivered outcomes. Because the sandbox does not emit courier POD status, <strong>Rescued %</strong> is shown as <strong>Unavailable</strong>.
          </span>
          <span className="font-mono text-slate-500">
            LLM mode: {metrics?.cost_assumptions.llm_mode || 'deterministic'}
          </span>
        </div>

        {/* Filters */}
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3">
          <div className="relative min-w-[210px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search AWB, NDR ID, customer, city, brand..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-slate-400 focus:bg-white"
            />
          </div>
          <select value={reasonFilter} onChange={(e) => setReasonFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
            <option value="">All reasons</option>
            {Object.entries(REASON_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select value={langFilter} onChange={(e) => setLangFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
            <option value="">All languages</option>
            <option value="en">English</option>
            <option value="hinglish">Hinglish</option>
            <option value="hi">Hindi (हिन्दी)</option>
            <option value="ta">Tamil (தமிழ்)</option>
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
            <option value="">All statuses</option>
            {Object.entries(STATUS_META).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </select>
          <select value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
            <option value="">All brands</option>
            {uniqueBrands.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
          <button
            onClick={() => setAttentionOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              attentionOnly
                ? 'border-amber-400 bg-amber-100 text-amber-900'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" /> Needs Attention Queue
          </button>
          <button onClick={() => void fetchAll()} className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50" title="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </section>

        {/* Split-pane workspace */}
        <section className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Case List */}
          <div className="flex max-h-[680px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-5">
            <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
              <span className="text-xs font-semibold text-slate-800">Live NDR Queue ({cases.length})</span>
              <span className="text-[11px] text-slate-400">Auto-refreshes 10s</span>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading queue...</div>
            ) : cases.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <Bot className="h-8 w-8 text-slate-300" />
                <div>
                  <p className="text-sm font-medium text-slate-700">No NDR cases yet</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Click <strong>+ Sandbox NDR</strong> to create a live shipment in the TMS sandbox, or <strong>Poll TMS</strong> to ingest open NDRs.
                  </p>
                </div>
                <button
                  onClick={() => setShowNewNdrModal(true)}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                >
                  Create First Live Sandbox NDR
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 overflow-y-auto">
                {cases.map((c) => {
                  const st = STATUS_META[c.status] || { label: c.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
                  const isResolved = Boolean(c.resolved_at);
                  const sla = formatSlaCountdown(c.sla_due_at, isResolved, nowMs);
                  const active = c.conversation_id === selectedId;
                  return (
                    <button
                      key={c.conversation_id}
                      onClick={() => setSelectedId(c.conversation_id)}
                      className={`flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition ${
                        active ? 'bg-slate-50 ring-1 ring-inset ring-slate-300' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-slate-900">{c.customer_name}</span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {LANG_LABELS[c.language] || c.language}
                            </span>
                            {c.human_takeover && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                Human
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                            <code className="font-mono text-slate-700">{c.awb}</code>
                            <span>·</span>
                            <span>{c.brand}</span>
                            <span>·</span>
                            <span>{c.address?.city}</span>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 tabular-nums text-[10px] font-medium ${
                            sla.urgent ? 'text-rose-600' : 'text-slate-400'
                          }`}
                        >
                          {sla.text}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[11px] font-medium text-slate-600">
                          {REASON_LABELS[c.reason_code] || c.reason_code} · ₹{c.cod_amount}
                        </span>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${st.cls}`}>
                          {st.label}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Detail Pane */}
          <div className="flex max-h-[680px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-7">
            {!selected ? (
              <div className="flex flex-1 items-center justify-center p-10 text-xs text-slate-400">
                Select a shipment to inspect its conversation, TMS timeline, and controls.
              </div>
            ) : (
              <>
                {/* Case header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">{selected.customer_name}</h2>
                      <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                        {selected.awb}
                      </code>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${(STATUS_META[selected.status] || STATUS_META.OPEN).cls}`}>
                        {(STATUS_META[selected.status] || { label: selected.status }).label}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {selected.brand} · {selected.customer_phone_masked} · {REASON_LABELS[selected.reason_code] || selected.reason_code} · Attempt #{selected.attempt_no}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      disabled={busy || selected.opted_out || selected.tms_action_confirmed}
                      onClick={() => void handleReminder()}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      title="Max 1 reminder, then hand to ops"
                    >
                      <Bell className="h-3.5 w-3.5" />
                      {selected.reminder_sent ? 'Hand to Ops' : 'Send Reminder'}
                    </button>
                    {selected.human_takeover ? (
                      <button
                        disabled={busy}
                        onClick={() => void handleTakeoverToggle(false)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-700"
                      >
                        <UserCheck className="h-3.5 w-3.5" /> Resume Bot
                      </button>
                    ) : (
                      <button
                        disabled={busy}
                        onClick={() => void handleTakeoverToggle(true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-amber-700"
                      >
                        <Hand className="h-3.5 w-3.5" /> Take Over
                      </button>
                    )}
                    <Link
                      href={`/chat?caseId=${selected.conversation_id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Sim Chat
                    </Link>
                  </div>
                </div>

                {/* Handoff summary banner */}
                {(selected.handoff_summary || selected.next_recommended_action) && (
                  <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-2 text-[11px] text-slate-700">
                    <span className="font-semibold text-slate-900">Summary:</span>{' '}
                    {selected.handoff_summary || 'Active automated conversation.'}{' '}
                    {selected.next_recommended_action && (
                      <span className="text-slate-500">· Next: {selected.next_recommended_action}</span>
                    )}
                  </div>
                )}

                {/* Tabs */}
                <div className="flex border-b border-slate-100 px-4 text-xs">
                  {(['chat', 'timeline', 'details'] as const).map((t) => (
                    <button
                      key={t}
                      onClick={() => setActiveTab(t)}
                      className={`border-b-2 px-3 py-2 font-medium capitalize transition ${
                        activeTab === t
                          ? 'border-slate-900 text-slate-900'
                          : 'border-transparent text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      {t === 'timeline' ? `Timeline (${selected.timeline.length})` : t}
                    </button>
                  ))}
                </div>

                {/* Tab body */}
                {activeTab === 'chat' && (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex-1 space-y-2.5 overflow-y-auto bg-slate-50/50 p-4">
                      {selected.messages.map((m) => (
                        <div
                          key={m.id}
                          className={`flex ${m.role === 'customer' ? 'justify-start' : 'justify-end'}`}
                        >
                          <div
                            className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed shadow-sm ${
                              m.role === 'customer'
                                ? 'rounded-tl-sm border border-slate-200 bg-white text-slate-800'
                                : m.role === 'operator'
                                  ? 'rounded-tr-sm bg-amber-600 text-white'
                                  : 'rounded-tr-sm bg-slate-900 text-white'
                            }`}
                          >
                            <div className="mb-0.5 flex items-center justify-between gap-3 text-[10px] opacity-75">
                              <span className="font-semibold uppercase">
                                {m.role === 'agent' ? 'DellOS Bot' : m.role === 'operator' ? 'Ops Human' : 'Customer'}
                              </span>
                              <span>{fmtTime(m.at)}</span>
                            </div>
                            <p className="whitespace-pre-wrap">{m.text}</p>
                          </div>
                        </div>
                      ))}
                      {selected.opted_out && (
                        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[11px] font-medium text-rose-700">
                          STOP enforced — local block active. Zero outbound messages permitted.
                        </div>
                      )}
                      {selected.human_takeover && !selected.opted_out && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-[11px] font-medium text-amber-900">
                          Automation paused during human takeover ({selected.takeover_by || 'Ops'}).
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 border-t border-slate-100 bg-white p-3">
                      <input
                        value={operatorText}
                        onChange={(e) => setOperatorText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSendOperator();
                        }}
                        disabled={selected.opted_out || busy}
                        placeholder={
                          selected.opted_out
                            ? 'Blocked — customer sent STOP'
                            : 'Send manual operator reply (promise guard active)...'
                        }
                        className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-slate-400 focus:bg-white disabled:opacity-50"
                      />
                      <button
                        disabled={selected.opted_out || !operatorText.trim() || busy}
                        onClick={() => void handleSendOperator()}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        <Send className="h-3.5 w-3.5" /> Send
                      </button>
                    </div>
                  </div>
                )}

                {activeTab === 'timeline' && (
                  <div className="flex-1 overflow-y-auto p-4">
                    <ol className="relative space-y-3 border-l border-slate-200 pl-4">
                      {selected.timeline.map((ev) => (
                        <li key={ev.id} className="relative">
                          <span
                            className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-white ${
                              ev.status === 'ok'
                                ? 'bg-emerald-500'
                                : ev.status === 'warn'
                                  ? 'bg-amber-500'
                                  : ev.status === 'error'
                                    ? 'bg-rose-500'
                                    : 'bg-sky-500'
                            }`}
                          />
                          <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 ring-1 ring-slate-200">
                                  {ev.source}
                                </span>
                                <code className="font-mono text-[11px] font-semibold text-slate-900">{ev.event}</code>
                              </div>
                              <span className="text-[10px] text-slate-400">{new Date(ev.at).toLocaleString('en-IN')}</span>
                            </div>
                            <p className="mt-1 text-xs text-slate-600">{ev.detail}</p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {activeTab === 'details' && (
                  <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      <DetailBox label="NDR ID" value={selected.ndr_id} mono />
                      <DetailBox label="AWB" value={selected.awb} mono />
                      <DetailBox label="TMS Status" value={selected.tms_status || 'NDR'} />
                      <DetailBox label="Payment Mode" value={selected.payment_mode} />
                      <DetailBox label="COD Amount" value={`₹${selected.cod_amount}`} />
                      <DetailBox label="Masked Phone" value={selected.customer_phone_masked} mono />
                      <DetailBox label="City / Pincode" value={`${selected.address.city} / ${selected.address.pincode}`} />
                      <DetailBox label="Est. Case Cost" value={`₹${selected.estimated_cost_inr.toFixed(2)}`} />
                      <DetailBox label="LLM Tokens" value={`${selected.llm_tokens_in + selected.llm_tokens_out} (${selected.llm_calls} calls)`} />
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <h3 className="font-semibold text-slate-800">Last TMS Write Outcome</h3>
                      {selected.last_write_outcome ? (
                        <div className="mt-1.5 space-y-1 text-slate-600">
                          <div>Action: <code className="font-mono font-semibold text-slate-900">{selected.last_write_outcome.action}</code></div>
                          <div>Status: <strong className="uppercase">{selected.last_write_outcome.status}</strong> {selected.last_write_outcome.reconciled ? '(Reconciled after lost response)' : ''}</div>
                          <div>Idempotency Key: <code className="font-mono text-[11px]">{selected.last_write_outcome.idempotency_key}</code></div>
                          {selected.last_write_outcome.error && (
                            <div className="text-rose-700">Error: {selected.last_write_outcome.error}</div>
                          )}
                        </div>
                      ) : (
                        <p className="mt-1 text-slate-500">No TMS write-back executed yet.</p>
                      )}
                    </div>

                    {selected.tms_payment_link && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                        <span className="font-semibold">Mock Prepaid Link (TMS):</span>{' '}
                        <code className="font-mono text-[11px]">{selected.tms_payment_link}</code>
                      </div>
                    )}
                    {selected.tms_next_attempt && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                        <span className="font-semibold">TMS Next Attempt:</span>{' '}
                        {selected.tms_next_attempt.date} ({selected.tms_next_attempt.slot})
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </main>

      {/* New Sandbox NDR Modal */}
      {showNewNdrModal && (
        <Modal title="Create Live TMS Sandbox NDR" onClose={() => setShowNewNdrModal(false)}>
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">
              Creates a real NDR event in the Dellivery TMS sandbox (auto-provisions a sandbox tenant key if <code>TMS_API_KEY</code> is not set) and opens its rescue conversation.
            </p>
            <label className="block">
              <span className="font-medium text-slate-700">Customer Name</span>
              <input value={newNdrName} onChange={(e) => setNewNdrName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-medium text-slate-700">NDR Reason Code</span>
              <select value={newNdrReason} onChange={(e) => setNewNdrReason(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2">
                <option value="CUSTOMER_NOT_REACHABLE">CUSTOMER_NOT_REACHABLE</option>
                <option value="FUTURE_DELIVERY_REQUESTED">FUTURE_DELIVERY_REQUESTED</option>
                <option value="ADDRESS_ISSUE">ADDRESS_ISSUE</option>
                <option value="COD_NOT_READY">COD_NOT_READY</option>
                <option value="CUSTOMER_REFUSED">CUSTOMER_REFUSED</option>
              </select>
            </label>
            <label className="block">
              <span className="font-medium text-slate-700">Initial Language</span>
              <select value={newNdrLang} onChange={(e) => setNewNdrLang(e.target.value as Language)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2">
                <option value="en">English</option>
                <option value="hinglish">Hinglish</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="ta">Tamil (தமிழ்)</option>
              </select>
            </label>
            <button disabled={busy} onClick={() => void handleCreateSandboxNdr()} className="w-full rounded-lg bg-slate-900 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              {busy ? 'Creating...' : 'Create & Open Conversation'}
            </button>
          </div>
        </Modal>
      )}

      {/* Poll TMS Modal */}
      {showPollModal && (
        <Modal title="Poll Open NDRs from TMS" onClose={() => setShowPollModal(false)}>
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">
              Polls <code>GET /v1/ndr?status=open</code> with pagination, 30 req/min/key rate limit, and <code>ndr_id</code> deduplication.
            </p>
            <label className="block">
              <span className="font-medium text-slate-700">TMS API Key (optional if env TMS_API_KEY is set)</span>
              <input
                type="password"
                value={pollApiKey}
                onChange={(e) => setPollApiKey(e.target.value)}
                placeholder="Bearer key (not stored in git/logs)"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
              />
            </label>
            <button disabled={busy} onClick={() => void handlePollTms()} className="w-full rounded-lg bg-slate-900 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              {busy ? 'Polling...' : 'Poll 10 Open NDRs'}
            </button>
          </div>
        </Modal>
      )}

      {/* Brand Config Modal */}
      {showBrandModal && (
        <Modal title="Per-Brand Configuration" onClose={() => setShowBrandModal(false)} wide>
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
              <strong>Locked Global Safety Rules:</strong> STOP blocks all messages, PII masked in LLM prompts/logs, no refund/discount/free-delivery promises, max 1 reminder, IST date &amp; pincode checks. Brand configs cannot override these.
            </div>
            <div className="max-h-[380px] space-y-2 overflow-y-auto pr-1">
              {brands.map((b) => (
                <div key={b.brand} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5">
                  <div className="min-w-[140px]">
                    <div className="font-semibold text-slate-900">{b.brand}</div>
                    <div className="text-[10px] text-slate-500">Languages: {b.languages.join(', ')}</div>
                  </div>
                  <select
                    value={b.tone}
                    onChange={(e) => void handleUpdateBrand({ ...b, tone: e.target.value as BrandConfig['tone'] })}
                    className="rounded border border-slate-200 px-2 py-1 text-[11px]"
                  >
                    <option value="friendly">friendly</option>
                    <option value="formal">formal</option>
                    <option value="concise">concise</option>
                  </select>
                  <div className="flex flex-wrap gap-1.5">
                    {(['reattempt', 'address_update', 'prepaid', 'rto'] as const).map((act) => {
                      const on = b.allowed_actions.includes(act);
                      return (
                        <button
                          key={act}
                          onClick={() =>
                            void handleUpdateBrand({
                              ...b,
                              allowed_actions: on
                                ? b.allowed_actions.filter((x) => x !== act)
                                : [...b.allowed_actions, act],
                            })
                          }
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            on
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                              : 'border-slate-200 bg-slate-100 text-slate-400 line-through'
                          }`}
                        >
                          {act}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function MetricCard({
  label,
  value,
  sub,
  icon,
  highlight,
  muted,
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
  highlight?: boolean;
  muted?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-3 shadow-sm ${
        highlight
          ? 'border-amber-300 bg-amber-50/70'
          : muted
            ? 'border-slate-200 bg-slate-50'
            : 'border-slate-200 bg-white'
      }`}
    >
      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
        <span>{label}</span>
        {icon}
      </div>
      <div className={`mt-1 text-xl font-semibold tracking-tight tabular-nums ${muted ? 'text-slate-500' : 'text-slate-900'}`}>
        {value}
      </div>
      <div className="mt-0.5 truncate text-[10px] text-slate-500" title={sub}>{sub}</div>
    </div>
  );
}

function DetailBox({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50 p-2.5">
      <div className="text-[10px] uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`mt-0.5 truncate font-medium text-slate-900 ${mono ? 'font-mono text-[11px]' : ''}`}>{value}</div>
    </div>
  );
}

function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]">
      <div className={`w-full rounded-2xl border border-slate-200 bg-white p-5 shadow-xl ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
