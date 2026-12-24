'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  Hand,
  Inbox,
  Info,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import type { BrandConfig, ConversationCase, Language, OpsMetrics } from '@/lib/types';
import {
  computeIssueBreakdown,
  computeRecoveryCounts,
  matchesRecoveryStage,
  type RecoveryStageKey,
} from '@/lib/stages';
import { IssuesDonutCard, RecoveryFlowHero } from '@/components/RecoveryHero';

type SafeCase = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;

interface HealthInfo {
  ok: boolean;
  service: string;
  storage_backend: string;
  storage_reachable: boolean;
  redis_rate_limiter: string;
  require_shared_redis: boolean;
  eval_hooks_enabled: boolean;
  tms_poll_configured: boolean;
  cron_secret_configured: boolean;
  webhook_secret_configured: boolean;
  demo_mode?: string;
  ops_auth_mode?: string;
  opt_out_send_confirmation: boolean;
  reminder_delay_minutes: number;
  ops_handoff_delay_minutes: number;
  llm_fallback_configured: boolean;
  at: string;
}

type QueueTab = 'all' | 'attention' | 'waiting' | 'resolved';

const ATTENTION_STATUSES = new Set(['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN']);
const WAITING_STATUSES = new Set(['OPEN', 'AWAITING_CUSTOMER', 'AWAITING_CONFIRMATION', 'REMINDER_SENT']);
const RESOLVED_STATUSES = new Set([
  'RESOLVED_REATTEMPT',
  'RESOLVED_ADDRESS',
  'RESOLVED_PREPAID',
  'RESOLVED_RTO',
  'OPTED_OUT',
  'CLOSED_POLITELY',
]);

const REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Customer unreachable',
  FUTURE_DELIVERY_REQUESTED: 'Requested later date',
  ADDRESS_ISSUE: 'Address issue',
  COD_NOT_READY: 'Cash not ready',
  CUSTOMER_REFUSED: 'Delivery refused',
};

const LANG_LABELS: Record<string, string> = {
  en: 'English',
  hinglish: 'Hinglish',
  hi: 'हिन्दी',
  ta: 'தமிழ்',
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  OPEN: { label: 'Open', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  AWAITING_CUSTOMER: { label: 'Waiting for reply', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  AWAITING_CONFIRMATION: { label: 'Awaiting confirmation', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  REMINDER_SENT: { label: 'Reminder sent (1/1)', cls: 'bg-amber-50 text-amber-900 border-amber-200' },
  RESOLVED_REATTEMPT: { label: 'TMS: Re-attempt set', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  RESOLVED_ADDRESS: { label: 'TMS: Address updated', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  RESOLVED_PREPAID: { label: 'TMS: Prepaid link', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  RESOLVED_RTO: { label: 'TMS: Return confirmed', cls: 'bg-slate-100 text-slate-800 border-slate-300' },
  OPTED_OUT: { label: 'Opted out (STOP)', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  CLOSED_POLITELY: { label: 'Closed politely', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  NEEDS_ATTENTION: { label: 'Needs attention', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  HANDED_TO_OPS: { label: 'Handed to ops', cls: 'bg-rose-100 text-rose-900 border-rose-300' },
  ACTION_UNCERTAIN: { label: 'TMS write uncertain', cls: 'bg-rose-100 text-rose-900 border-rose-300' },
};

function isAttention(c: SafeCase) {
  return ATTENTION_STATUSES.has(c.status) || c.human_takeover;
}
function isWaiting(c: SafeCase) {
  return WAITING_STATUSES.has(c.status) && !c.human_takeover;
}
function isResolved(c: SafeCase) {
  return RESOLVED_STATUSES.has(c.status);
}

function getLatestCustomerMessage(c: SafeCase) {
  for (let i = c.messages.length - 1; i >= 0; i--) {
    if (c.messages[i].role === 'customer') return c.messages[i];
  }
  return null;
}

const EVENT_LABELS: Record<string, string> = {
  NDR_RECEIVED: 'Delivery exception received',
  OUTREACH_SENT: 'Opening message sent (simulated)',
  OUTREACH_BLOCKED_OPT_OUT: 'Opening message blocked (STOP)',
  CUSTOMER_REPLIED: 'Customer replied',
  PINCODE_CHECKED: 'Pincode checked with TMS',
  PINCODE_CHECK_LOCAL_ONLY: 'Pincode format checked (no live TMS key)',
  PINCODE_CHECK_FAILED: 'Pincode lookup failed',
  CONFIRMATION_REQUESTED: 'Asked customer to confirm',
  WRITE_BLOCKED_VALIDATION: 'Action blocked by validation rule',
  TMS_WRITE_CONFIRMED: 'TMS action confirmed',
  TMS_WRITE_RECONCILED_CONFIRMED: 'TMS action confirmed (recovered after lost response)',
  TMS_WRITE_REJECTED: 'TMS rejected action',
  TMS_WRITE_UNCERTAIN: 'TMS write outcome uncertain',
  TMS_WRITE_SKIPPED_NO_KEY: 'TMS write skipped (no API key)',
  REATTEMPT_DUPLICATE_PREVENTED: 'Duplicate reschedule prevented (booking verified)',
  REATTEMPT_DUPLICATE_PREVENTED_UNVERIFIED: 'Duplicate reschedule blocked (verify in TMS)',
  REATTEMPT_CHANGE_REQUESTED: 'Reschedule change held for ops',
  REATTEMPT_STATE_MISMATCH: 'Live TMS booking differs from prior record',
  BOOKING_VERIFY_FAILED: 'Could not verify existing booking in TMS',
  OPT_OUT_ENFORCED: 'STOP opt-out saved locally',
  STOP_NO_REPLY_POLICY: 'No reply sent after STOP (strict policy)',
  MESSAGE_BLOCKED_AFTER_STOP: 'Blocked message after STOP',
  TMS_OPT_OUT_CONFIRMED: 'TMS opt-out confirmed',
  TMS_OPT_OUT_FAILED_LOCAL_KEPT: 'TMS opt-out failed (local block retained)',
  FORBIDDEN_PROMISE_AVOIDED: 'Blocked refund/discount/free promise',
  COURIER_REASON_DISPUTED: 'Customer disputed reported reason (routed for neutral ops check)',
  OFF_TOPIC_REDIRECT: 'Redirected off-topic message',
  CLOSED_POLITELY: 'Closed politely without TMS change',
  REMINDER_SENT: 'Single reminder sent (1/1)',
  HANDED_TO_OPS: 'Handed off to ops desk',
  HUMAN_TAKEOVER: 'Human takeover started (bot paused)',
  AUTOMATION_RESUMED: 'Automation resumed',
  AUTOMATION_PAUSED: 'Bot reply paused (human takeover)',
  OPERATOR_MSG_SENT: 'Manual operator reply sent',
  OPERATOR_MSG_FILTERED: 'Operator message blocked by promise guard',
  NEEDS_ATTENTION: 'Flagged for ops attention',
};

function deriveConfirmationLabel(c: SafeCase): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  if (c.tms_action_confirmed || c.last_write_outcome?.status === 'confirmed') {
    return { label: 'Yes — confirmed', tone: 'ok' };
  }
  if (c.pending_action) {
    return { label: 'Pending customer confirmation', tone: 'warn' };
  }
  if (c.status === 'ACTION_UNCERTAIN') {
    return { label: 'Yes — write outcome uncertain', tone: 'warn' };
  }
  return { label: 'Not confirmed yet', tone: 'muted' };
}

function deriveValidationSummary(c: SafeCase): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  const blocked = c.timeline.find((e) => e.event === 'WRITE_BLOCKED_VALIDATION');
  const pinBad = c.timeline.find((e) => e.event === 'PINCODE_CHECKED' && e.status === 'warn');
  const dupVerified = c.timeline.find((e) => e.event === 'REATTEMPT_DUPLICATE_PREVENTED');
  if (dupVerified) return { label: 'Verified existing booking retained', tone: 'ok' };
  if (blocked) return { label: blocked.detail, tone: 'warn' };
  if (pinBad) return { label: 'Pincode failed serviceability check', tone: 'warn' };
  if (c.tms_action_confirmed) return { label: 'Passed date/slot/pincode rules', tone: 'ok' };
  if (c.timeline.some((e) => e.event === 'PINCODE_CHECKED' && e.status === 'ok')) {
    return { label: 'Pincode verified serviceable', tone: 'ok' };
  }
  return { label: 'No rule checks run yet', tone: 'muted' };
}

function deriveResolutionSource(c: SafeCase): string {
  if (c.opted_out) return 'Strict STOP policy';
  if (c.last_write_outcome?.status === 'confirmed') {
    return c.last_write_outcome.reconciled
      ? 'TMS reconciled after lost response'
      : c.source === 'eval'
        ? 'Automated assistant (eval hook)'
        : 'Automated assistant → TMS';
  }
  if (c.human_takeover) return `Operations agent (${c.takeover_by || 'Ops Desk'})`;
  if (c.status === 'CLOSED_POLITELY') return 'Automated safety close (no write)';
  if (c.status === 'HANDED_TO_OPS') return 'Max-1-reminder ops handoff';
  if (c.status === 'NEEDS_ATTENTION' || c.status === 'ACTION_UNCERTAIN') return 'Pending ops review';
  return 'In progress';
}

function getTmsStatusSummary(c: SafeCase): { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' } {
  const o = c.last_write_outcome;
  const dupVerified = c.timeline.some((e) => e.event === 'REATTEMPT_DUPLICATE_PREVENTED');
  if (!o) return { label: 'No TMS update sent yet', tone: 'muted' };
  if (o.status === 'confirmed') {
    if (dupVerified) return { label: `Existing booking retained (${o.action}, verified)`, tone: 'ok' };
    return {
      label: o.reconciled ? `Confirmed (${o.action}, recovered after lost response)` : `Confirmed (${o.action})`,
      tone: 'ok',
    };
  }
  if (o.status === 'uncertain') {
    return { label: `Uncertain (${o.action}) — verify in TMS before retry`, tone: 'err' };
  }
  return { label: `Rejected by TMS (${o.action})`, tone: 'warn' };
}

function formatCaseTiming(c: SafeCase, nowMs: number): { ageText: string; firstMsgText: string } {
  const createdMs = Date.parse(c.created_at);
  const ageMin = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 60_000)) : null;
  const ageText =
    ageMin === null ? 'Age —' : ageMin < 60 ? `Age ${ageMin}m` : `Age ${Math.floor(ageMin / 60)}h ${ageMin % 60}m`;
  const firstOut = c.messages.find((m) => m.role === 'agent' || m.role === 'operator');
  if (!firstOut || !Number.isFinite(createdMs)) return { ageText, firstMsgText: 'No outbound msg yet' };
  const outMin = Math.max(0, Math.round((Date.parse(firstOut.at) - createdMs) / 60_000));
  return { ageText, firstMsgText: `1st sim msg +${outMin}m` };
}

function formatSla(slaDueIso: string, resolved: boolean, nowMs: number) {
  if (resolved) return null;
  const diffSec = Math.round((Date.parse(slaDueIso) - nowMs) / 1000);
  if (diffSec <= 0) {
    const overdueMin = Math.max(1, Math.floor(Math.abs(diffSec) / 60));
    return { text: `Overdue ${overdueMin}m`, urgent: true };
  }
  const m = Math.floor(diffSec / 60);
  return { text: `${m}m left`, urgent: m < 5 };
}

function fmtShortTime(iso: string) {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function fmtClock(iso: string) {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export default function DeliveryExceptionsPage() {
  const [allCases, setAllCases] = useState<SafeCase[]>([]);
  const [metrics, setMetrics] = useState<(OpsMetrics & { storage_backend?: string }) | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [healthCheckedAt, setHealthCheckedAt] = useState<string | null>(null);
  const [brands, setBrands] = useState<BrandConfig[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'conversation' | 'timeline' | 'details'>('conversation');

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Filters & tabs
  const [tab, setTab] = useState<QueueTab>('all');
  const [stageFilter, setStageFilter] = useState<RecoveryStageKey | null>(null);
  const [q, setQ] = useState('');
  const [reasonFilter, setReasonFilter] = useState('');
  const [langFilter, setLangFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');

  // Composer & modals
  const [operatorText, setOperatorText] = useState('');
  const [showSystemStatus, setShowSystemStatus] = useState(false);
  const [showBrandModal, setShowBrandModal] = useState(false);
  const [showCreateTestModal, setShowCreateTestModal] = useState(false);
  const [showPollModal, setShowPollModal] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);

  const [testReason, setTestReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [testLang, setTestLang] = useState<Language>('en');
  const [testName, setTestName] = useState('Test Customer');
  const [pollApiKey, setPollApiKey] = useState('');

  const notify = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 4500);
  };

  const fetchAll = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const [cRes, mRes, hRes] = await Promise.all([
        fetch('/api/cases', { cache: 'no-store' }),
        fetch('/api/metrics', { cache: 'no-store' }),
        fetch('/api/health', { cache: 'no-store' }),
      ]);
      if (!cRes.ok || !mRes.ok) {
        throw new Error(`Unable to load cases (HTTP ${cRes.status}/${mRes.status}).`);
      }
      const cJson = (await cRes.json()) as { cases: SafeCase[] };
      const mJson = (await mRes.json()) as OpsMetrics & { storage_backend?: string };
      setAllCases(cJson.cases || []);
      setMetrics(mJson);
      setLoadError(null);

      // Only record system health when /api/health actually responded with JSON.
      try {
        const hJson = (await hRes.json()) as HealthInfo;
        setHealth(hJson);
        setHealthCheckedAt(new Date().toISOString());
      } catch {
        setHealth(null);
      }

      setSelectedId((prev) => (prev && cJson.cases.some((x) => x.conversation_id === prev) ? prev : prev));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach the DellOS server.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const fetchBrands = useCallback(async () => {
    try {
      const res = await fetch('/api/brands', { cache: 'no-store' });
      if (!res.ok) throw new Error('Could not load brand rules.');
      const json = (await res.json()) as { brands: BrandConfig[] };
      setBrands(json.brands || []);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to load brand settings.');
    }
  }, []);

  useEffect(() => {
    void fetchAll(false);
    const poll = window.setInterval(() => void fetchAll(false), 10_000);
    const tick = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [fetchAll]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedId(null);
        setShowSystemStatus(false);
        setShowBrandModal(false);
        setShowCreateTestModal(false);
        setShowPollModal(false);
        setShowToolsMenu(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tabCounts = useMemo(
    () => ({
      all: allCases.length,
      attention: allCases.filter(isAttention).length,
      waiting: allCases.filter(isWaiting).length,
      resolved: allCases.filter(isResolved).length,
    }),
    [allCases],
  );

  const uniqueBrands = useMemo(
    () => [...new Set(allCases.map((c) => c.brand))].sort(),
    [allCases],
  );

  const stageCounts = useMemo(() => computeRecoveryCounts(allCases), [allCases]);
  const issueBreakdown = useMemo(() => computeIssueBreakdown(allCases), [allCases]);

  const filteredCases = useMemo(() => {
    const query = q.trim().toLowerCase();
    return allCases.filter((c) => {
      if (tab === 'attention' && !isAttention(c)) return false;
      if (tab === 'waiting' && !isWaiting(c)) return false;
      if (tab === 'resolved' && !isResolved(c)) return false;
      if (stageFilter && !matchesRecoveryStage(c, stageFilter)) return false;
      if (reasonFilter && c.reason_code !== reasonFilter) return false;
      if (langFilter && c.language !== langFilter) return false;
      if (brandFilter && c.brand !== brandFilter) return false;
      if (query) {
        const hay = `${c.awb} ${c.ndr_id} ${c.customer_name} ${c.brand} ${c.address?.city || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [allCases, tab, stageFilter, q, reasonFilter, langFilter, brandFilter]);

  const hasActiveFilters = Boolean(q.trim() || stageFilter || reasonFilter || langFilter || brandFilter || tab !== 'all');
  const filterKey = `${tab}|${stageFilter || ''}|${reasonFilter}|${langFilter}|${brandFilter}|${q.trim()}`;

  const clearFilters = () => {
    setTab('all');
    setStageFilter(null);
    setQ('');
    setReasonFilter('');
    setLangFilter('');
    setBrandFilter('');
  };

  const selected = useMemo(
    () => allCases.find((c) => c.conversation_id === selectedId) ?? null,
    [allCases, selectedId],
  );

  const handleTakeover = async (takeover: boolean) => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${selected.conversation_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: takeover ? 'takeover' : 'release',
          operator_name: 'Ops Desk',
        }),
      });
      if (!res.ok) throw new Error('Could not update human takeover state.');
      notify('ok', takeover ? 'Automation paused. You are handling this case.' : 'Automation resumed.');
      await fetchAll(false);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Update failed.');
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
          operator_name: 'Ops Desk',
          text: operatorText.trim(),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not send operator reply.');
      setOperatorText('');
      notify('ok', 'Manual reply logged (simulated web chat).');
      await fetchAll(false);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Send failed.');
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
      if (data.action === 'sent_reminder') notify('ok', 'Reminder sent (1 of 1 allowed).');
      else if (data.action === 'handed_to_ops') notify('ok', 'Reminder limit reached — case handed to ops.');
      else notify('err', `Skipped: ${data.reason || 'not eligible'}`);
      await fetchAll(false);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTestCase = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/tms/sandbox-ndr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason_code: testReason,
          language: testLang,
          customer_name: testName.trim() || 'Test Customer',
        }),
      });
      const data = (await res.json()) as { case?: SafeCase; error?: string };
      if (!res.ok || !data.case) throw new Error(data.error || 'Could not create test case in TMS sandbox.');
      setShowCreateTestModal(false);
      await fetchAll(false);
      setTab('all');
      setSelectedId(data.case.conversation_id);
      setDetailTab('conversation');
      notify('ok', `Created test case ${data.case.awb} in the TMS sandbox.`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Unable to reach TMS sandbox.');
    } finally {
      setBusy(false);
    }
  };

  const handlePollTms = async () => {
    setBusy(true);
    setPollError(null);
    try {
      const res = await fetch('/api/tms/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: pollApiKey.trim() || undefined,
          max_pages: 1,
          per_page: 20,
        }),
      });
      const data = (await res.json()) as { fetched?: number; created?: number; deduplicated?: number; error?: string };
      if (!res.ok) throw new Error(data.error || `TMS fetch failed (HTTP ${res.status}).`);
      setShowPollModal(false);
      setPollApiKey('');
      await fetchAll(false);
      notify('ok', `Fetched ${data.fetched ?? 0} open NDRs (${data.created ?? 0} new, ${data.deduplicated ?? 0} already in queue).`);
    } catch (e) {
      setPollError(e instanceof Error ? e.message : 'Could not reach TMS.');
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
      if (!res.ok) throw new Error('Could not save brand rules.');
      await fetchBrands();
      notify('ok', `Saved rules for ${cfg.brand}.`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  };

  const systemOk = health ? health.ok && health.storage_reachable : null;

  return (
    <div className="flex min-h-screen overflow-x-hidden text-slate-900">
      {/* Deep Navy Sidebar Rail */}
      <aside className="hidden w-[216px] shrink-0 flex-col border-r border-[#1a2e52] bg-[#0f1f3d] text-slate-300 lg:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-white/10 px-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-teal-400 to-cyan-500 text-sm font-bold tracking-tight text-[#06202a] shadow-sm shadow-teal-500/20">
            D
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight text-white">DellOS</div>
            <div className="text-[10px] font-medium text-teal-300/85">NDR Rescue Control</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2.5 text-[13px] font-medium">
          <div className="flex items-center gap-2.5 rounded-lg border border-white/10 bg-white/10 px-3 py-2 text-white">
            <Inbox className="h-4 w-4 text-teal-300" />
            <span>Delivery exceptions</span>
          </div>
          <Link
            href={selected ? `/chat?caseId=${selected.conversation_id}` : '/chat'}
            className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-slate-300 transition hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
          >
            <span className="flex items-center gap-2.5">
              <MessageSquare className="h-4 w-4" />
              <span>Customer chat</span>
            </span>
            <span className="rounded-full bg-amber-400/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300 ring-1 ring-amber-400/30">
              Sim
            </span>
          </Link>
          <button
            onClick={() => {
              void fetchBrands();
              setShowBrandModal(true);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-slate-300 transition hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
          >
            <Settings2 className="h-4 w-4" />
            <span>Brand rules</span>
          </button>
          <button
            onClick={() => setShowSystemStatus(true)}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-slate-300 transition hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
          >
            <span className="flex items-center gap-2.5">
              <Activity className="h-4 w-4" />
              <span>System status</span>
            </span>
            <span
              className={`h-2 w-2 rounded-full ${
                systemOk === true ? 'bg-teal-400' : systemOk === false ? 'bg-rose-400' : 'bg-slate-500'
              }`}
              title={systemOk === true ? 'Healthy' : systemOk === false ? 'Degraded' : 'Not checked'}
            />
          </button>
        </nav>

        <div className="border-t border-white/10 p-3.5 text-[11px] leading-relaxed text-slate-400">
          <div className="mb-1 inline-flex rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[9px] font-semibold text-amber-200">
            Public Sandbox Demo
          </div>
          <div className="text-[10px]">Open for judging (no login). Web chat is simulated against the TMS sandbox; no real WhatsApp sent.</div>
        </div>
      </aside>

      {/* Mobile Nav Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 bg-white p-4 shadow-xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <span className="text-sm font-semibold">DellOS Operations</span>
              <button onClick={() => setMobileNavOpen(false)} className="rounded p-1 hover:bg-slate-100" aria-label="Close navigation">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1 text-sm">
              <button onClick={() => setMobileNavOpen(false)} className="flex w-full items-center gap-2.5 rounded-lg bg-slate-100 px-3 py-2 font-medium text-slate-900">
                <Inbox className="h-4 w-4" /> Delivery exceptions
              </button>
              <Link href={selected ? `/chat?caseId=${selected.conversation_id}` : '/chat'} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-slate-700 hover:bg-slate-50">
                <MessageSquare className="h-4 w-4" /> Customer chat (Simulated)
              </Link>
              <button
                onClick={() => {
                  setMobileNavOpen(false);
                  void fetchBrands();
                  setShowBrandModal(true);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-700 hover:bg-slate-50"
              >
                <Settings2 className="h-4 w-4" /> Brand rules
              </button>
              <button
                onClick={() => {
                  setMobileNavOpen(false);
                  setShowSystemStatus(true);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-700 hover:bg-slate-50"
              >
                <Activity className="h-4 w-4" /> System status
              </button>
            </div>
          </div>
          <button className="flex-1 bg-slate-900/40" onClick={() => setMobileNavOpen(false)} aria-label="Close overlay" />
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header */}
        <header className="sticky top-0 z-20 border-b border-slate-200/90 bg-white/95 backdrop-blur-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <button
                onClick={() => setMobileNavOpen(true)}
                className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 lg:hidden"
                aria-label="Open menu"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[15px] font-semibold tracking-tight text-slate-900 sm:text-base">Delivery exceptions</h1>
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                    Sandbox Demo (no login)
                  </span>
                </div>
                <p className="truncate text-[11px] text-slate-500">
                  Failed COD deliveries awaiting simulated reply, TMS confirmation, or ops review.
                </p>
              </div>
            </div>

            <div className="flex w-full flex-wrap items-center justify-end gap-1.5 sm:w-auto">
              {/* Quiet UI reload (clearly distinct from TMS fetch) */}
              <button
                onClick={() => void fetchAll(true)}
                disabled={refreshing}
                title="Reload stored cases in this view (does not poll the TMS)"
                className="inline-flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-200 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh view</span>
              </button>

              {/* Secondary grouped sandbox & system tools */}
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={showToolsMenu}
                  aria-haspopup="menu"
                  onClick={() => setShowToolsMenu((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      systemOk === true ? 'bg-teal-500' : systemOk === false ? 'bg-rose-500' : 'bg-slate-300'
                    }`}
                  />
                  <span>Sandbox tools</span>
                  <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition ${showToolsMenu ? 'rotate-180' : ''}`} />
                </button>
                {showToolsMenu && (
                  <>
                    <button
                      type="button"
                      aria-label="Close tools menu"
                      className="fixed inset-0 z-30 cursor-default"
                      onClick={() => setShowToolsMenu(false)}
                    />
                    <div
                      role="menu"
                      className="absolute right-0 z-40 mt-1.5 w-56 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-lg motion-safe:animate-[dellosFadeIn_140ms_ease-out]"
                    >
                      <button
                        role="menuitem"
                        onClick={() => {
                          setShowToolsMenu(false);
                          setShowCreateTestModal(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-slate-800 hover:bg-teal-50 hover:text-teal-900"
                      >
                        <Plus className="h-3.5 w-3.5 text-teal-600" />
                        <span>
                          <span className="block">Create test case</span>
                          <span className="block text-[10px] font-normal text-slate-500">New synthetic sandbox NDR</span>
                        </span>
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          setShowToolsMenu(false);
                          void fetchBrands();
                          setShowBrandModal(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-slate-800 hover:bg-slate-50"
                      >
                        <Settings2 className="h-3.5 w-3.5 text-slate-500" />
                        <span>
                          <span className="block">Brand rules</span>
                          <span className="block text-[10px] font-normal text-slate-500">Tone, languages, allowed actions</span>
                        </span>
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          setShowToolsMenu(false);
                          setShowSystemStatus(true);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-slate-800 hover:bg-slate-50"
                      >
                        <span className="flex items-center gap-2">
                          <Activity className="h-3.5 w-3.5 text-slate-500" />
                          <span>
                            <span className="block">System status</span>
                            <span className="block text-[10px] font-normal text-slate-500">Redis, rate limit, model mode</span>
                          </span>
                        </span>
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            systemOk === true ? 'bg-teal-500' : systemOk === false ? 'bg-rose-500' : 'bg-slate-300'
                          }`}
                        />
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Primary operational action: polls live TMS API */}
              <button
                onClick={() => {
                  setPollError(null);
                  setShowPollModal(true);
                }}
                title="Poll open NDRs from the live TMS API"
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-1"
              >
                <span>Fetch from TMS</span>
              </button>
            </div>
          </div>
        </header>

        {toast && (
          <div
            role="status"
            className={`fixed right-4 top-16 z-50 rounded-lg border px-3.5 py-2 text-xs font-medium shadow-md ${
              toast.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {toast.text}
          </div>
        )}

        <main className="mx-auto flex w-full min-w-0 max-w-[1440px] flex-1 flex-col gap-3 overflow-x-hidden px-4 py-3.5 sm:px-5">
          {/* Disconnected / Load Error Banner */}
          {loadError && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-900">
              <div className="flex items-center gap-2">
                <WifiOff className="h-4 w-4 shrink-0" />
                <span>
                  <strong>Disconnected:</strong> {loadError}
                </span>
              </div>
              <button
                onClick={() => void fetchAll(true)}
                className="rounded-md border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-800 hover:bg-rose-100"
              >
                Retry
              </button>
            </div>
          )}

          {/* 4 Required KPI Cards — compact, zero truncation */}
          <section aria-label="Operations metrics" className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
            <KpiCard
              label="Contacted"
              value={
                metrics
                  ? metrics.total_cases > 0
                    ? `${metrics.contacted_count} / ${metrics.total_cases}`
                    : '0'
                  : '—'
              }
              meta={
                metrics && metrics.contacted_pct !== null
                  ? `${metrics.contacted_pct}% simulated outbound`
                  : 'No cases yet'
              }
              definition="Cases with at least one simulated outbound agent or operator message (not verified WhatsApp delivery)."
              icon={<Send className="h-3.5 w-3.5 text-sky-700" />}
              accent="sky"
            />
            <KpiCard
              label="Resolved"
              value={metrics ? `${metrics.resolved_count}` : '—'}
              meta={
                metrics
                  ? `${metrics.tms_confirmed_count} TMS confirmed`
                  : '—'
              }
              definition="Conversation reached a terminal state (TMS update confirmed, opted out, or closed politely)."
              icon={<CheckCircle2 className="h-3.5 w-3.5 text-teal-700" />}
              accent="teal"
            />
            <KpiCard
              label="Rescued %"
              value={metrics?.delivery_data_available ? `${metrics.rescued_pct}%` : 'Unavailable'}
              meta={
                metrics?.delivery_data_available
                  ? 'Delivered ÷ with POD'
                  : 'POD feed unavailable'
              }
              definition="Actual delivered shipments divided by shipments with final POD status. Reschedules are never counted as delivered."
              icon={<AlertCircle className="h-3.5 w-3.5 text-slate-500" />}
              accent="muted"
              muted={!metrics?.delivery_data_available}
            />
            <KpiCard
              label="Time to resolve"
              value={
                metrics && metrics.median_time_to_resolve_minutes !== null
                  ? `${metrics.median_time_to_resolve_minutes} min`
                  : '—'
              }
              meta={
                metrics && metrics.avg_time_to_resolve_minutes !== null
                  ? `Median (avg ${metrics.avg_time_to_resolve_minutes}m)`
                  : 'No resolved cases yet'
              }
              definition="Median minutes from case creation until conversation reached a terminal resolution."
              icon={<Clock className="h-3.5 w-3.5 text-[#0f1f3d]" />}
              accent="navy"
            />
          </section>

          {/* Compact Cohesive Recovery Flow + Clickable Donut Chart */}
          <section className="grid grid-cols-1 gap-3 xl:grid-cols-12" aria-label="Recovery pipeline and issue breakdown">
            <RecoveryFlowHero
              counts={stageCounts}
              total={allCases.length}
              loading={loading}
              activeStage={stageFilter}
              onSelectStage={setStageFilter}
            />
            <IssuesDonutCard
              items={issueBreakdown}
              total={allCases.length}
              loading={loading}
              activeReason={reasonFilter}
              reasonLabels={REASON_LABELS}
              onSelectReason={setReasonFilter}
            />
          </section>

          {/* Primary Queue Workspace */}
          <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dellos-card">
            {/* Tabs backed by real case states */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 pt-2">
              <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Case queue tabs">
                {(
                  [
                    { key: 'all', label: 'All cases', count: tabCounts.all, warn: false },
                    { key: 'attention', label: 'Needs attention', count: tabCounts.attention, warn: tabCounts.attention > 0 },
                    { key: 'waiting', label: 'Waiting for reply', count: tabCounts.waiting, warn: false },
                    { key: 'resolved', label: 'Resolved', count: tabCounts.resolved, warn: false },
                  ] as const
                ).map((t) => {
                  const active = tab === t.key;
                  return (
                    <button
                      key={t.key}
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTab(t.key)}
                      className={`inline-flex shrink-0 items-center gap-1 border-b-2 px-2 pb-2 pt-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 sm:gap-1.5 sm:px-3 sm:text-xs ${
                        active
                          ? 'border-teal-600 text-slate-900'
                          : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      <span>{t.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                          t.warn
                            ? 'bg-rose-100 text-rose-800'
                            : active
                              ? 'bg-[#0f1f3d] text-white'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {t.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="pb-1.5 text-[11px] text-slate-400">
                Auto-refreshes every 10s
              </span>
            </div>

            {/* Search & Filters */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
              <div className="relative w-full min-w-0 sm:w-auto sm:min-w-[210px] sm:flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search by AWB, NDR ID, customer, brand, or city"
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs outline-none focus:border-teal-500"
                />
              </div>
              <select
                value={reasonFilter}
                onChange={(e) => setReasonFilter(e.target.value)}
                aria-label="Filter by issue"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="">All issues</option>
                {Object.entries(REASON_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
              <select
                value={langFilter}
                onChange={(e) => setLangFilter(e.target.value)}
                aria-label="Filter by language"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="">All languages</option>
                {Object.entries(LANG_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                aria-label="Filter by brand"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="">All brands</option>
                {uniqueBrands.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
              {hasActiveFilters && (
                <button
                  onClick={clearFilters}
                  className="rounded-lg px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
                >
                  Clear filters
                </button>
              )}
            </div>

            {/* Table Content / States */}
            {loading ? (
              <div className="space-y-2 p-4" aria-busy="true">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-12 animate-pulse rounded-lg bg-slate-100" />
                ))}
                <p className="pt-1 text-center text-xs text-slate-400">Loading delivery exceptions…</p>
              </div>
            ) : loadError && allCases.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                <WifiOff className="h-7 w-7 text-rose-400" />
                <p className="text-sm font-medium text-slate-800">Unable to load cases</p>
                <p className="max-w-sm text-xs text-slate-500">
                  The server did not respond. Check your connection or system status and try refreshing.
                </p>
                <button
                  onClick={() => void fetchAll(true)}
                  className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Refresh cases
                </button>
              </div>
            ) : allCases.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                <Inbox className="h-7 w-7 text-slate-300" />
                <p className="text-sm font-medium text-slate-800">No cases in the queue yet</p>
                <p className="max-w-md text-xs text-slate-500">
                  Use <strong>Fetch from TMS</strong> to import open NDRs using a TMS API key, or <strong>Create test case</strong> to generate a sandbox NDR for testing.
                </p>
                <div className="mt-2 flex flex-wrap justify-center gap-2">
                  <button
                    onClick={() => {
                      setPollError(null);
                      setShowPollModal(true);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Fetch from TMS
                  </button>
                  <button
                    onClick={() => setShowCreateTestModal(true)}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Create test case
                  </button>
                </div>
              </div>
            ) : filteredCases.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
                <Search className="h-6 w-6 text-slate-300" />
                <p className="text-sm font-medium text-slate-800">No matching cases</p>
                <p className="text-xs text-slate-500">
                  Your current tab or filters hid all {allCases.length} case{allCases.length === 1 ? '' : 's'} in the queue.
                </p>
                <button
                  onClick={clearFilters}
                  className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        <th className="px-4 py-2.5">Shipment</th>
                        <th className="px-4 py-2.5">Issue</th>
                        <th className="px-4 py-2.5">Latest customer response</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5">Next action</th>
                        <th className="px-4 py-2.5 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody key={filterKey} className="divide-y divide-slate-100 motion-safe:animate-[dellosFadeIn_180ms_ease-out]">
                      {filteredCases.map((c) => {
                        const st = STATUS_META[c.status] || { label: c.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
                        const lastMsg = getLatestCustomerMessage(c);
                        const sla = formatSla(c.sla_due_at, isResolved(c), nowMs);
                        const active = c.conversation_id === selectedId;
                        return (
                          <tr
                            key={c.conversation_id}
                            tabIndex={0}
                            onClick={() => {
                              setSelectedId(c.conversation_id);
                              setDetailTab('conversation');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedId(c.conversation_id);
                                setDetailTab('conversation');
                              }
                            }}
                            className={`cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500 ${
                              active ? 'bg-teal-50/50 shadow-[inset_3px_0_0_#0d9488]' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-4 py-2.5 align-top">
                              <div className="flex items-center gap-1.5">
                                <code className="font-mono text-xs font-semibold text-slate-900">{c.awb}</code>
                                {c.human_takeover && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                    Takeover
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                {c.brand} · {c.address?.city || '—'} · Attempt #{c.attempt_no}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              <div className="font-medium text-slate-800">
                                {REASON_LABELS[c.reason_code] || c.reason_code}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                {c.payment_mode} · ₹{c.cod_amount} · {LANG_LABELS[c.language] || c.language}
                              </div>
                            </td>
                            <td className="max-w-[260px] px-4 py-2.5 align-top">
                              {lastMsg ? (
                                <>
                                  <p className="line-clamp-2 text-slate-700">&ldquo;{lastMsg.text}&rdquo;</p>
                                  <p className="mt-0.5 text-[10px] text-slate-400">{fmtShortTime(lastMsg.at)}</p>
                                </>
                              ) : (
                                <span className="text-slate-400">No reply yet</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.cls}`}>
                                {st.label}
                              </span>
                            </td>
                            <td className="max-w-[220px] px-4 py-2.5 align-top">
                              <p className="line-clamp-2 text-slate-700">
                                {c.next_recommended_action || '—'}
                              </p>
                              {sla && (
                                <p className={`mt-0.5 tabular-nums text-[10px] font-medium ${sla.urgent ? 'text-rose-600' : 'text-slate-400'}`}>
                                  {sla.text}
                                </p>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right align-top">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedId(c.conversation_id);
                                  setDetailTab('conversation');
                                }}
                                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-teal-300 hover:bg-teal-50 hover:text-teal-900"
                              >
                                View
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Stacked Cards */}
                <div key={filterKey} className="divide-y divide-slate-100 motion-safe:animate-[dellosFadeIn_180ms_ease-out] md:hidden">
                  {filteredCases.map((c) => {
                    const st = STATUS_META[c.status] || { label: c.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
                    const lastMsg = getLatestCustomerMessage(c);
                    const sla = formatSla(c.sla_due_at, isResolved(c), nowMs);
                    return (
                      <button
                        key={c.conversation_id}
                        onClick={() => {
                          setSelectedId(c.conversation_id);
                          setDetailTab('conversation');
                        }}
                        className="flex w-full flex-col gap-1.5 px-4 py-3 text-left hover:bg-slate-50"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <code className="font-mono text-xs font-semibold text-slate-900">{c.awb}</code>
                            <span className="ml-1.5 text-[11px] text-slate-500">{c.brand}</span>
                          </div>
                          <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${st.cls}`}>
                            {st.label}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {REASON_LABELS[c.reason_code] || c.reason_code} · ₹{c.cod_amount} · {LANG_LABELS[c.language] || c.language}
                        </div>
                        <p className="line-clamp-1 text-xs text-slate-700">
                          {lastMsg ? `“${lastMsg.text}”` : <span className="text-slate-400">No reply yet</span>}
                        </p>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="truncate">{c.next_recommended_action || '—'}</span>
                          {sla && <span className={`shrink-0 tabular-nums ${sla.urgent ? 'text-rose-600' : ''}`}>{sla.text}</span>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </main>
      </div>

      {/* Case Detail Drawer (Overlay on mobile, sleek side sheet on desktop) */}
      {selected && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <button
            className="flex-1 bg-slate-900/30 motion-safe:animate-[dellosBackdropIn_160ms_ease-out]"
            onClick={() => setSelectedId(null)}
            aria-label="Close case panel"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`Case details for ${selected.awb}`}
            className="flex h-full w-full max-w-[560px] flex-col border-l border-slate-200 bg-white shadow-2xl motion-safe:animate-[dellosSlideIn_200ms_ease-out]"
          >
            {/* Drawer Header */}
            <div className="dellos-navy-surface flex items-start justify-between gap-3 border-b border-white/10 px-5 py-3.5 text-white">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-white/10 px-2 py-0.5 font-mono text-sm font-semibold text-white ring-1 ring-white/15">
                    {selected.awb}
                  </code>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${(STATUS_META[selected.status] || STATUS_META.OPEN).cls}`}>
                    {(STATUS_META[selected.status] || { label: selected.status }).label}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-slate-200">
                  {selected.customer_name} · {selected.customer_phone_masked} · {selected.brand} · {REASON_LABELS[selected.reason_code] || selected.reason_code}
                </p>
                {(() => {
                  const timing = formatCaseTiming(selected, nowMs);
                  return (
                    <p className="mt-0.5 text-[11px] text-teal-200/85">
                      {timing.ageText} · {timing.firstMsgText} · Created {fmtShortTime(selected.created_at)}
                    </p>
                  );
                })()}
              </div>
              <button
                onClick={() => setSelectedId(null)}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Action Bar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-5 py-2.5">
              {selected.human_takeover ? (
                <button
                  disabled={busy}
                  onClick={() => void handleTakeover(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <UserCheck className="h-3.5 w-3.5" /> Resume automation
                </button>
              ) : (
                <button
                  disabled={busy}
                  onClick={() => void handleTakeover(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  <Hand className="h-3.5 w-3.5" /> Take over
                </button>
              )}
              <button
                disabled={busy || selected.opted_out || selected.tms_action_confirmed || selected.human_takeover}
                onClick={() => void handleReminder()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                title="Sends at most 1 reminder, then hands off to ops"
              >
                <Bell className="h-3.5 w-3.5" />
                {selected.reminder_sent ? 'Hand off to ops' : 'Send reminder'}
              </button>
              <Link
                href={`/chat?caseId=${selected.conversation_id}`}
                className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Customer chat
              </Link>
            </div>

            {/* 6-Item Case Clarity Summary */}
            {(() => {
              const tms = getTmsStatusSummary(selected);
              const confirm = deriveConfirmationLabel(selected);
              const validation = deriveValidationSummary(selected);
              const lastCustomer = getLatestCustomerMessage(selected);
              return (
                <div className="grid grid-cols-1 gap-2 border-b border-slate-100 px-5 py-3 text-xs sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Failure reason</div>
                    <div className="mt-0.5 font-medium text-slate-900">
                      {REASON_LABELS[selected.reason_code] || selected.reason_code}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Customer confirmed?</div>
                    <div className={`mt-0.5 font-medium ${confirm.tone === 'ok' ? 'text-emerald-800' : confirm.tone === 'warn' ? 'text-amber-800' : 'text-slate-600'}`}>
                      {confirm.label}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Customer request</div>
                    <div className="mt-0.5 text-slate-800">
                      {selected.pending_action?.summary_text
                        ? `Pending: ${selected.pending_action.summary_text}`
                        : lastCustomer
                          ? `“${lastCustomer.text}”`
                          : 'No reply yet'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Rule validation</div>
                    <div className={`mt-0.5 font-medium ${validation.tone === 'ok' ? 'text-teal-800' : validation.tone === 'warn' ? 'text-amber-800' : 'text-slate-600'}`}>
                      {validation.label}
                    </div>
                  </div>
                  <div
                    className={`rounded-lg border p-2.5 ${
                      tms.tone === 'ok'
                        ? 'border-teal-200 bg-teal-50/70 text-teal-900'
                        : tms.tone === 'err'
                          ? 'border-rose-200 bg-rose-50/70 text-rose-900'
                          : tms.tone === 'warn'
                            ? 'border-amber-200 bg-amber-50/70 text-amber-900'
                            : 'border-slate-200 bg-slate-50/70 text-slate-700'
                    }`}
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wide opacity-75">TMS action status</div>
                    <div className="mt-0.5 font-medium">{tms.label}</div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Resolution source</div>
                    <div className="mt-0.5 font-medium text-slate-800">{deriveResolutionSource(selected)}</div>
                  </div>
                  <div className="rounded-lg border border-teal-200/70 bg-teal-50/40 p-2.5 sm:col-span-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-teal-800">Next action</div>
                    <div className="mt-0.5 font-medium text-slate-900">{selected.next_recommended_action || '—'}</div>
                  </div>
                </div>
              );
            })()}

            {/* Detail Tabs */}
            <div className="flex border-b border-slate-200 px-5 text-xs">
              {(
                [
                  { key: 'conversation', label: `Conversation (${selected.messages.length})` },
                  { key: 'timeline', label: `Activity timeline (${selected.timeline.length})` },
                  { key: 'details', label: 'Shipment details' },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  onClick={() => setDetailTab(t.key)}
                  className={`border-b-2 px-3 py-2.5 font-medium transition ${
                    detailTab === t.key
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Tab Body */}
            {detailTab === 'conversation' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex-1 space-y-2.5 overflow-y-auto bg-slate-50/60 p-4">
                  {selected.messages.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">
                      No messages sent (customer may be opted out locally).
                    </p>
                  ) : (
                    selected.messages.map((m) => (
                      <div key={m.id} className={`flex ${m.role === 'customer' ? 'justify-start' : 'justify-end'}`}>
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed shadow-xs ${
                            m.role === 'customer'
                              ? 'rounded-tl-sm border border-slate-200 bg-white text-slate-800'
                              : m.role === 'operator'
                                ? 'rounded-tr-sm bg-amber-600 text-white'
                                : 'rounded-tr-sm bg-slate-900 text-white'
                          }`}
                        >
                          <div className="mb-0.5 flex items-center justify-between gap-3 text-[10px] opacity-75">
                            <span className="font-medium">
                              {m.role === 'agent'
                                ? 'Automated assistant'
                                : m.role === 'operator'
                                  ? 'Operations agent'
                                  : selected.source === 'demo'
                                    ? 'Simulated customer chat'
                                    : selected.source === 'eval'
                                      ? 'Customer (eval hook)'
                                      : 'Customer message'}
                            </span>
                            <span>{fmtClock(m.at)}</span>
                          </div>
                          <p className="whitespace-pre-wrap">{m.text}</p>
                        </div>
                      </div>
                    ))
                  )}
                  {selected.opted_out && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-center text-[11px] font-medium text-rose-800">
                      Customer opted out (STOP). Future automated and manual messages are blocked.
                    </div>
                  )}
                  {selected.human_takeover && !selected.opted_out && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-[11px] font-medium text-amber-900">
                      Automation paused during human takeover ({selected.takeover_by || 'Ops Desk'}).
                    </div>
                  )}
                </div>

                <div className="border-t border-slate-200 bg-white p-3">
                  <div className="flex items-center gap-2">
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
                          : 'Write a manual operator reply (promise guard active)'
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
                  <p className="mt-1.5 text-[10px] text-slate-400">
                    Simulated web chat channel. Refund, discount, and free-delivery promises are blocked in code.
                    {!selected.human_takeover && !selected.opted_out && (
                      <span className="ml-1 font-medium text-amber-700">
                        Note: automation is still active — click Take over to pause bot replies.
                      </span>
                    )}
                  </p>
                </div>
              </div>
            )}

            {detailTab === 'timeline' && (
              <div className="flex-1 overflow-y-auto p-5">
                <ol className="relative space-y-3 border-l border-slate-200 pl-4">
                  {selected.timeline.map((ev) => {
                    const stBadge =
                      ev.status === 'ok'
                        ? { label: 'Confirmed', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
                        : ev.status === 'warn'
                          ? { label: 'Pending / Review', cls: 'bg-amber-50 text-amber-900 border-amber-200' }
                          : ev.status === 'error'
                            ? { label: ev.event === 'TMS_WRITE_UNCERTAIN' ? 'Uncertain' : 'Failed', cls: 'bg-rose-50 text-rose-800 border-rose-200' }
                            : { label: 'Info', cls: 'bg-sky-50 text-sky-800 border-sky-200' };
                    return (
                    <li key={ev.id} className="relative">
                      <span
                        className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white ${
                          ev.status === 'ok'
                            ? 'bg-emerald-500'
                            : ev.status === 'warn'
                              ? 'bg-amber-500'
                              : ev.status === 'error'
                                ? 'bg-rose-500'
                                : 'bg-sky-500'
                        }`}
                      />
                      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-600 ring-1 ring-slate-200">
                              {ev.source}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-900">
                              {EVENT_LABELS[ev.event] || ev.event}
                            </span>
                            <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold ${stBadge.cls}`}>
                              {stBadge.label}
                            </span>
                          </div>
                          <span className="text-[10px] tabular-nums text-slate-400">{fmtShortTime(ev.at)}</span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600">{ev.detail}</p>
                      </div>
                    </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {detailTab === 'details' && (
              <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <DetailBox label="AWB" value={selected.awb} mono />
                  <DetailBox label="NDR ID" value={selected.ndr_id} mono />
                  <DetailBox label="Brand" value={selected.brand} />
                  <DetailBox label="Issue" value={REASON_LABELS[selected.reason_code] || selected.reason_code} />
                  <DetailBox label="Payment mode" value={selected.payment_mode} />
                  <DetailBox label="COD amount" value={`₹${selected.cod_amount}`} />
                  <DetailBox label="Delivery attempts" value={`${selected.attempt_no}`} />
                  <DetailBox label="Language" value={LANG_LABELS[selected.language] || selected.language} />
                  <DetailBox label="Masked phone" value={selected.customer_phone_masked} mono />
                  <DetailBox label="City / pincode" value={`${selected.address?.city || '—'} / ${selected.address?.pincode || '—'}`} />
                  <DetailBox label="Street address" value="Redacted in API responses" />
                  <DetailBox label="TMS status" value={selected.tms_status || 'NDR'} />
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h3 className="font-semibold text-slate-800">TMS write audit</h3>
                  {selected.last_write_outcome ? (
                    <dl className="mt-2 space-y-1 text-slate-600">
                      <div className="flex justify-between gap-2">
                        <dt>Action</dt>
                        <dd><code className="font-mono text-slate-900">{selected.last_write_outcome.action}</code></dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt>Outcome</dt>
                        <dd className="font-medium uppercase text-slate-900">
                          {selected.last_write_outcome.status}
                          {selected.last_write_outcome.reconciled ? ' (reconciled)' : ''}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt>Attempts</dt>
                        <dd>{selected.last_write_outcome.attempts}</dd>
                      </div>
                      <div className="pt-1">
                        <dt className="text-[11px] text-slate-500">Idempotency key</dt>
                        <dd><code className="break-all font-mono text-[10px] text-slate-700">{selected.last_write_outcome.idempotency_key}</code></dd>
                      </div>
                      {selected.last_write_outcome.error && (
                        <div className="pt-1 text-rose-700">Error: {selected.last_write_outcome.error}</div>
                      )}
                    </dl>
                  ) : (
                    <p className="mt-1 text-slate-500">No TMS write-back executed for this case yet.</p>
                  )}
                </div>

                {selected.tms_next_attempt && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                    <strong>Confirmed next attempt:</strong> {selected.tms_next_attempt.date} ({selected.tms_next_attempt.slot})
                  </div>
                )}
                {selected.tms_payment_link && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                    <div className="font-semibold">Prepaid link (sandbox)</div>
                    <code className="break-all font-mono text-[11px]">{selected.tms_payment_link}</code>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 p-3 text-[11px] text-slate-500">
                  <div><strong>Modeled case cost:</strong> ₹{selected.estimated_cost_inr.toFixed(2)} (estimate, not billed spend)</div>
                  <div className="mt-0.5"><strong>LLM calls:</strong> {selected.llm_calls} ({selected.llm_tokens_in + selected.llm_tokens_out} tokens)</div>
                  {selected.handoff_summary && <div className="mt-1 text-slate-700"><strong>Summary:</strong> {selected.handoff_summary}</div>}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Create Test Case Modal (Sandbox NDR) */}
      {showCreateTestModal && (
        <Modal title="Create test case (TMS sandbox)" onClose={() => setShowCreateTestModal(false)}>
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
              <strong>Test action:</strong> Creates a synthetic NDR in the live Dellivery TMS sandbox so you can test the chat and write-back flow.
            </div>
            <label className="block">
              <span className="font-medium text-slate-700">Customer name</span>
              <input value={testName} onChange={(e) => setTestName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" />
            </label>
            <label className="block">
              <span className="font-medium text-slate-700">Delivery issue</span>
              <select value={testReason} onChange={(e) => setTestReason(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2">
                {Object.entries(REASON_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v} ({k})</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-medium text-slate-700">Starting language</span>
              <select value={testLang} onChange={(e) => setTestLang(e.target.value as Language)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2">
                {Object.entries(LANG_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </label>
            <button
              disabled={busy}
              onClick={() => void handleCreateTestCase()}
              className="w-full rounded-lg bg-slate-900 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Creating test case…' : 'Create test case'}
            </button>
          </div>
        </Modal>
      )}

      {/* Fetch from TMS Modal */}
      {showPollModal && (
        <Modal title="Fetch open NDRs from TMS" onClose={() => setShowPollModal(false)}>
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">
              Imports open NDRs from <code className="font-mono">GET /v1/ndr?status=open</code> with pagination, rate limiting (30 req/min/key), and duplicate prevention.
            </p>
            <label className="block">
              <span className="font-medium text-slate-700">TMS API key</span>
              <input
                type="password"
                value={pollApiKey}
                onChange={(e) => setPollApiKey(e.target.value)}
                placeholder="Paste sandbox key (optional if server TMS_API_KEY is set)"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
              />
            </label>
            {pollError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
                {pollError}
              </div>
            )}
            <button
              disabled={busy}
              onClick={() => void handlePollTms()}
              className="w-full rounded-lg bg-slate-900 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Fetching from TMS…' : 'Fetch open NDRs'}
            </button>
          </div>
        </Modal>
      )}

      {/* Brand Rules Modal */}
      {showBrandModal && (
        <Modal title="Brand rules" onClose={() => setShowBrandModal(false)} wide>
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">
              <strong>Locked global safety rules:</strong> STOP blocks all messages, PII is masked in logs and prompts, no refund/discount/free-delivery promises, max 1 reminder, and date/pincode validation apply to every brand.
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

      {/* Compact System Status Modal (only verified /api/health values) */}
      {showSystemStatus && (
        <Modal title="System status" onClose={() => setShowSystemStatus(false)}>
          {!health ? (
            <div className="space-y-2 text-xs text-slate-600">
              <div className="flex items-center gap-2 font-medium text-rose-700">
                <AlertTriangle className="h-4 w-4" /> Could not verify system health right now.
              </div>
              <button
                onClick={() => void fetchAll(true)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
              >
                Check again
              </button>
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                <StatusRow
                  label="Storage backend"
                  value={health.storage_backend}
                  ok={health.storage_reachable}
                  note={health.storage_reachable ? 'Reachable (live ping)' : 'Unreachable'}
                />
                <StatusRow
                  label="TMS rate limiter"
                  value={health.redis_rate_limiter}
                  ok={health.redis_rate_limiter === 'upstash-redis' || !health.require_shared_redis}
                  note="30 req/min/key"
                />
                <StatusRow
                  label="Evaluator hooks"
                  value={health.eval_hooks_enabled ? 'Enabled' : 'Disabled'}
                  ok={health.eval_hooks_enabled}
                />
                <StatusRow
                  label="Server TMS polling key"
                  value={health.tms_poll_configured ? 'Configured' : 'Not set'}
                  ok={health.tms_poll_configured}
                />
                <StatusRow
                  label="Demo access mode"
                  value={health.demo_mode || 'public-sandbox'}
                  ok={true}
                  note="Open sandbox for judging (no login); crons/webhooks still protected"
                />
                <StatusRow
                  label="Cron / webhook secrets"
                  value={`${health.cron_secret_configured ? 'Cron set' : 'Cron unset'} · ${health.webhook_secret_configured ? 'Webhook set' : 'Webhook unset'}`}
                  ok={health.cron_secret_configured && health.webhook_secret_configured}
                />
                <StatusRow
                  label="Model mode"
                  value={health.llm_fallback_configured ? 'LLM fallback configured' : 'Deterministic (no LLM)'}
                  ok={true}
                  note={metrics?.cost_assumptions.llm_mode}
                />
                <StatusRow
                  label="Reminder policy"
                  value={`1 reminder after ${health.reminder_delay_minutes}m → ops after ${health.ops_handoff_delay_minutes}m`}
                  ok={true}
                />
                <StatusRow
                  label="STOP policy"
                  value={health.opt_out_send_confirmation ? '1 confirmation allowed' : 'Strict (0 messages after STOP)'}
                  ok={true}
                />
              </div>
              <p className="text-[11px] text-slate-400">
                Last verified: {healthCheckedAt ? fmtShortTime(healthCheckedAt) : '—'}
              </p>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  meta,
  definition,
  icon,
  muted,
  accent = 'navy',
}: {
  label: string;
  value: string;
  meta: string;
  definition: string;
  icon: React.ReactNode;
  muted?: boolean;
  accent?: 'sky' | 'teal' | 'amber' | 'navy' | 'muted';
}) {
  const accentBorder =
    accent === 'sky'
      ? 'border-l-sky-500'
      : accent === 'teal'
        ? 'border-l-teal-500'
        : accent === 'amber'
          ? 'border-l-amber-500'
          : accent === 'navy'
            ? 'border-l-[#0f1f3d]'
            : 'border-l-slate-300';
  const iconWell =
    accent === 'sky'
      ? 'bg-sky-50 ring-sky-200/70'
      : accent === 'teal'
        ? 'bg-teal-50 ring-teal-200/70'
        : accent === 'amber'
          ? 'bg-amber-50 ring-amber-200/70'
          : accent === 'navy'
            ? 'bg-slate-100 ring-slate-200'
            : 'bg-slate-100 ring-slate-200';
  return (
    <div
      className={`dellos-card flex items-center justify-between gap-3 rounded-xl border border-slate-200/90 border-l-[3px] bg-white px-3.5 py-2.5 transition motion-safe:duration-200 hover:-translate-y-px hover:border-slate-300 ${accentBorder}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600">{label}</span>
          <button
            type="button"
            title={definition}
            aria-label={`${label} definition: ${definition}`}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            <Info className="h-3 w-3" />
          </button>
        </div>
        <div className={`mt-0.5 text-xl font-bold leading-tight tracking-tight tabular-nums ${muted ? 'text-slate-500' : 'text-[#0f1f3d]'}`}>
          {value}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-slate-500">{meta}</div>
      </div>
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 ${iconWell}`}>
        {icon}
      </span>
    </div>
  );
}

function DetailBox({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-0.5 truncate text-slate-900 ${mono ? 'font-mono text-[11px]' : 'font-medium'}`}>{value}</div>
    </div>
  );
}

function StatusRow({ label, value, ok, note }: { label: string; value: string; ok: boolean; note?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <div>
        <div className="font-medium text-slate-800">{label}</div>
        {note && <div className="text-[10px] text-slate-500">{note}</div>}
      </div>
      <div className="flex items-center gap-1.5 text-right">
        <span className="font-mono text-[11px] text-slate-700">{value}</span>
        {ok ? (
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
        ) : (
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        )}
      </div>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full rounded-xl border border-slate-200 bg-white shadow-xl motion-safe:animate-[dellosFadeIn_160ms_ease-out] ${wide ? 'max-w-2xl' : 'max-w-md'}`}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <button
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/30"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}
