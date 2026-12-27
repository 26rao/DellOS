'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
  Layers3,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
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
  type RecoveryStageKey,
} from '@/lib/stages';
import { IssueBreakdown, RecoveryFlowHero } from '@/components/RecoveryHero';
import { ACTION_LABELS, LANG_LABELS, REASON_LABELS, STATUS_META } from '@/components/case-status';
import { ExceptionQueue, nextCaseStep } from '@/components/exception-queue';
import { getCaseCities, isCaseHistory, needsCaseAttention, type QueueFilters } from '@/lib/work-queue';
import { useSandboxCreate } from '@/lib/use-sandbox-create';
import { describeReminder, getReminderAction } from '@/lib/reminder-policy';
import { outreachEvidence, requestEvidence, resolutionSource } from '@/lib/case-evidence';
import { formatInr, formatIst } from '@/lib/display-format';
import { exampleLimit } from '@/lib/sandbox-examples';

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

const initialQueue: QueueFilters = {
  view: 'active', sort: 'priority', query: '', issue: '', language: '', brand: '', city: '', stage: null,
};
const workspaceMedia = '(min-width: 1280px)';
const subscribeWorkspace = (callback: () => void) => {
  const media = window.matchMedia(workspaceMedia);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
};
const getWorkspaceMode = () => window.matchMedia(workspaceMedia).matches;
const getServerWorkspaceMode = () => false;

const EVENT_LABELS: Record<string, string> = {
  NDR_RECEIVED: 'Delivery exception received',
  OUTREACH_SENT: 'Opening message sent (simulated)',
  OUTREACH_BLOCKED_OPT_OUT: 'Opening message blocked (STOP)',
  CUSTOMER_REPLIED: 'Customer replied',
  PINCODE_CHECKED: 'Pincode checked with TMS',
  PINCODE_CHECK_LOCAL_ONLY: 'Pincode format checked (no live TMS key)',
  PINCODE_CHECK_FAILED: 'Pincode lookup failed',
  CONFIRMATION_REQUESTED: 'Asked customer to confirm',
  CUSTOMER_CONFIRMED_ACTION: 'Customer confirmed the proposal',
  CONFLICTING_WRITE_HELD: 'Different write held for ops review',
  ADDRESS_STORAGE_UNAVAILABLE: 'Private address access unavailable',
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
  REATTEMPT_PREFLIGHT_FAILED: 'Booking check unavailable',
  STALE_CONFIRMATION_HELD: 'Confirmation held after request changed',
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
  if (c.opted_out) return { label: 'Opt-out requested', tone: 'warn' };
  if (c.pending_action) {
    return { label: 'Pending customer confirmation', tone: 'warn' };
  }
  const confirmation = c.timeline.findLastIndex((event) => event.event === 'CUSTOMER_CONFIRMED_ACTION');
  const proposal = c.timeline.findLastIndex((event) => event.event === 'CONFIRMATION_REQUESTED');
  if (confirmation > proposal) {
    return { label: 'Customer confirmed', tone: 'ok' };
  }
  if (c.tms_action_confirmed || c.last_write_outcome?.status === 'confirmed') return { label: 'Unknown from recorded events', tone: 'muted' };
  if (c.status === 'ACTION_UNCERTAIN') {
    return { label: 'Check the timeline before retrying', tone: 'warn' };
  }
  return { label: 'Not confirmed yet', tone: 'muted' };
}

function deriveValidationSummary(c: SafeCase): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  const blocked = c.timeline.findLast((e) => e.event === 'WRITE_BLOCKED_VALIDATION');
  const pin = c.timeline.findLast((e) => e.event === 'PINCODE_CHECKED');
  const dupVerified = c.timeline.find((e) => e.event === 'REATTEMPT_DUPLICATE_PREVENTED');
  if (dupVerified) return { label: 'Verified existing booking retained', tone: 'ok' };
  if (c.tms_action_confirmed && c.last_write_outcome?.action === 'reattempt') return { label: 'Delivery date and slot validated', tone: 'ok' };
  if (c.tms_action_confirmed && c.last_write_outcome?.action === 'address_update') return { label: 'Pincode verified serviceable', tone: 'ok' };
  if (c.tms_action_confirmed) return { label: 'Brand action allowed', tone: 'ok' };
  if (blocked) return { label: blocked.detail, tone: 'warn' };
  if (pin?.status === 'warn') return { label: 'Pincode failed serviceability check', tone: 'warn' };
  if (pin?.status === 'ok') {
    return { label: 'Pincode verified serviceable', tone: 'ok' };
  }
  return { label: 'No rule checks run yet', tone: 'muted' };
}

function getTmsStatusSummary(c: SafeCase): { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' } {
  if (c.opted_out) {
    const event = c.timeline.findLast(({ event }) => event === 'TMS_OPT_OUT_CONFIRMED' || event === 'TMS_OPT_OUT_FAILED_LOCAL_KEPT');
    if (event?.event === 'TMS_OPT_OUT_CONFIRMED') return { label: 'Opt-out recorded in TMS', tone: 'ok' };
    if (event?.event === 'TMS_OPT_OUT_FAILED_LOCAL_KEPT') return { label: 'TMS opt-out unverified · Local block active', tone: 'warn' };
  }
  const o = c.last_write_outcome;
  const dupVerified = c.timeline.some((e) => e.event === 'REATTEMPT_DUPLICATE_PREVENTED');
  if (!o && c.tms_action_confirmed && c.tms_next_attempt) return { label: 'Existing booking verified in TMS', tone: 'ok' };
  if (!o) return c.status === 'ACTION_UNCERTAIN'
    ? { label: 'Confirmation unavailable. Review in TMS.', tone: 'warn' }
    : { label: c.pending_action ? 'Awaiting customer confirmation' : 'No write recorded', tone: 'muted' };
  if (o.status === 'confirmed') {
    if (dupVerified) return { label: `Existing booking retained (${ACTION_LABELS[o.action] || o.action}, verified)`, tone: 'ok' };
    return {
      label: o.reconciled ? `Confirmed (${ACTION_LABELS[o.action] || o.action}, recovered after lost response)` : `Confirmed (${ACTION_LABELS[o.action] || o.action})`,
      tone: 'ok',
    };
  }
  if (o.status === 'uncertain') {
    return { label: `Uncertain (${ACTION_LABELS[o.action] || o.action}) — verify in TMS before retry`, tone: 'err' };
  }
  return { label: o.status === 'skipped_policy' ? 'Write blocked by policy' : 'TMS rejected the request', tone: 'err' };
}

function formatDuration(elapsed: number): string {
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatOutreach(c: SafeCase, now: number): string {
  const { firstAt, dueAt, elapsed } = outreachEvidence(c);
  if (firstAt !== null) {
    const time = formatIst(new Date(firstAt).toISOString());
    if (elapsed === null || dueAt === null) return `${time} · attempt timing unavailable`;
    return `${time} · ${formatDuration(elapsed)} from attempt · ${firstAt <= dueAt ? 'within target' : 'past target'}`;
  }
  if (c.opted_out) return 'Blocked by opt-out';
  if (dueAt === null) return 'Target unavailable: no reliable attempt time';
  return dueAt <= now ? `Overdue by ${formatDuration(now - dueAt)}` : `Due ${formatIst(new Date(dueAt).toISOString())}`;
}

export default function DeliveryExceptionsPage() {
  const [allCases, setAllCases] = useState<SafeCase[]>([]);
  const [metrics, setMetrics] = useState<(OpsMetrics & { storage_backend?: string }) | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [healthCheckedAt, setHealthCheckedAt] = useState<string | null>(null);
  const [brands, setBrands] = useState<BrandConfig[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<SafeCase | null>(null);
  const [detailTab, setDetailTab] = useState<'conversation' | 'timeline' | 'details'>('conversation');

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Filters & tabs
  const [queueFilters, setQueueFilters] = useState<QueueFilters>(initialQueue);
  const changeFilters = (filters: Partial<QueueFilters>) => setQueueFilters((previous) => ({ ...previous, ...filters }));
  const [operatorDrafts, setOperatorDrafts] = useState<Record<string, string>>({});
  const requestVersion = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedFrom = useRef<HTMLButtonElement | null>(null);
  const workspaceHeading = useRef<HTMLHeadingElement | null>(null);
  const focusOpenedCase = useRef(false);
  const wideWorkspace = useSyncExternalStore(subscribeWorkspace, getWorkspaceMode, getServerWorkspaceMode);
  const [showSystemStatus, setShowSystemStatus] = useState(false);
  const [showBrandModal, setShowBrandModal] = useState(false);
  const [showCreateTestModal, setShowCreateTestModal] = useState(false);
  const sandboxCreate = useSandboxCreate();
  const [showPollModal, setShowPollModal] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const [pollPages, setPollPages] = useState(1);
  const [showGuide, setShowGuide] = useState(false);
  const [examplesLoading, setExamplesLoading] = useState(false);
  const [examplesError, setExamplesError] = useState<string | null>(null);
  const [examplesCount, setExamplesCount] = useState<number | null>(null);
  const importingExamples = useRef(false);
  const checkedCaseLink = useRef(false);
  const [caseLinkUnavailable, setCaseLinkUnavailable] = useState(false);

  const [testReason, setTestReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [testLang, setTestLang] = useState<Language>('en');
  const [testName, setTestName] = useState('Test Customer');
  const [pollApiKey, setPollApiKey] = useState('');

  const notify = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  };

  const fetchAll = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    const version = ++requestVersion.current;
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
      if (version !== requestVersion.current) return;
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

      const linked = checkedCaseLink.current ? null : new URLSearchParams(window.location.search).get('caseId');
      checkedCaseLink.current = true;
      if (linked) {
        const ownedCase = cJson.cases.find((c) => c.conversation_id === linked);
        if (ownedCase) {
          setSelectedId(ownedCase.conversation_id);
          setQueueFilters({ ...initialQueue, view: isCaseHistory(ownedCase) ? 'history' : 'active' });
        } else setCaseLinkUnavailable(true);
      } else setSelectedId((prev) => prev && cJson.cases.some((x) => x.conversation_id === prev) ? prev : null);
    } catch (err) {
      if (version === requestVersion.current) {
        setLoadError(err instanceof Error ? err.message : 'Unable to reach the DellOS server.');
      }
    } finally {
      if (version === requestVersion.current) {
        setLoading(false);
        setRefreshing(false);
      }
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
    try { setShowGuide(localStorage.getItem('dellos:guide-dismissed') !== '1'); }
    catch { setShowGuide(true); }
  }, []);

  const dismissGuide = () => {
    setShowGuide(false);
    try { localStorage.setItem('dellos:guide-dismissed', '1'); } catch { /* Dismiss for this visit. */ }
  };

  const loadExamples = async () => {
    if (importingExamples.current || examplesCount !== null) return;
    importingExamples.current = true;
    setExamplesLoading(true);
    setExamplesError(null);
    try {
      const submit = () => fetch('/api/tms/examples', { method: 'POST', signal: AbortSignal.timeout(58_000) });
      let response = await submit();
      if (response.status === 428) response = await submit();
      const result = await response.json().catch(() => null) as { count?: number; added?: number; error?: string } | null;
      if (!response.ok || typeof result?.count !== 'number') {
        setExamplesError(result?.error || 'DellOS could not confirm the import. Retry to check for saved examples.');
        return;
      }
      setExamplesCount(result.count);
      setQueueFilters(initialQueue);
      notify('ok', result.added ? `Loaded ${result.count} examples from the mock TMS.` : 'Sandbox examples are already loaded in this session.');
    } catch {
      setExamplesError('DellOS could not confirm the import. Retry to check for saved examples.');
    } finally {
      await fetchAll();
      setExamplesLoading(false);
      importingExamples.current = false;
    }
  };

  const closeCase = useCallback(() => {
    if (!selectedId) return;
    setSelectedId(null);
    focusOpenedCase.current = false;
    const trigger = openedFrom.current;
    openedFrom.current = null;
    requestAnimationFrame(() => {
      const visibleControl = trigger?.isConnected ? trigger : document.querySelector<HTMLButtonElement>(`[data-case-id="${CSS.escape(selectedId)}"]`);
      (visibleControl ?? document.getElementById('queue-title'))?.focus({ preventScroll: true });
    });
  }, [selectedId]);

  const openCase = (id: string, trigger: HTMLButtonElement, keyboard: boolean) => {
    openedFrom.current = trigger;
    focusOpenedCase.current = wideWorkspace && keyboard && id !== selectedId;
    setSelectedId(id);
    setDetailTab('conversation');
    if (wideWorkspace && keyboard && id === selectedId) workspaceHeading.current?.focus();
  };

  useEffect(() => {
    if (!selectedId || !wideWorkspace || !focusOpenedCase.current) return;
    focusOpenedCase.current = false;
    workspaceHeading.current?.focus();
  }, [selectedId, wideWorkspace]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeCase();
        setMobileNavOpen(false);
        setShowSystemStatus(false);
        setShowBrandModal(false);
        setShowCreateTestModal(false);
        setShowPollModal(false);
        setPollApiKey('');
        setShowToolsMenu(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeCase]);

  const stageCounts = useMemo(() => computeRecoveryCounts(allCases), [allCases]);
  const examplesLoaded = examplesCount !== null || allCases.filter((c) => c.sandbox_example).length >= exampleLimit;
  const issueBreakdown = useMemo(() => computeIssueBreakdown(allCases), [allCases]);
  const attentionCount = useMemo(() => allCases.filter(needsCaseAttention).length, [allCases]);
  const activeCities = useMemo(() => getCaseCities(allCases).filter((city) => city.active > 0)
    .sort((a, b) => b.active - a.active || a.label.localeCompare(b.label)).slice(0, 4), [allCases]);
  const openQueue = (filters: Partial<QueueFilters>) => {
    setQueueFilters({ ...initialQueue, ...filters });
    document.getElementById('queue-title')?.focus();
  };

  const selectRecoveryStage = (stage: RecoveryStageKey | null) => {
    openQueue({ stage, view: stage === 'needs_attention' ? 'attention' : stage ? 'all' : 'active' });
  };

  const selectedSummary = allCases.find((c) => c.conversation_id === selectedId);
  const summaryUpdatedAt = selectedSummary?.updated_at;
  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    void fetch(`/api/cases/${selectedId}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const { case: detail } = await response.json() as { case: SafeCase };
        if (!controller.signal.aborted) setSelectedDetail(detail);
      })
      .catch(() => { /* The case summary remains available if the transcript cannot be loaded. */ });
    return () => controller.abort();
  }, [selectedId, summaryUpdatedAt]);
  const selected = selectedSummary && selectedDetail?.conversation_id === selectedSummary.conversation_id &&
    selectedDetail.updated_at >= selectedSummary.updated_at ? selectedDetail : selectedSummary ?? null;
  const drawerRef = useDialogFocus<HTMLElement>(Boolean(selected && !wideWorkspace));
  const tmsResult = selected ? getTmsStatusSummary(selected) : null;
  const requiresAttention = selected ? needsCaseAttention(selected) : false;
  const source = selected && !selected.pending_action && selected.status !== 'ACTION_UNCERTAIN'
    ? resolutionSource(selected) : 'Unknown';
  const customerConfirmation = selected ? deriveConfirmationLabel(selected) : null;
  const operatorText = selected ? operatorDrafts[selected.conversation_id] || '' : '';
  const reminder = selected ? getReminderAction(selected, nowMs) : null;
  const reminderNote = reminder ? describeReminder(reminder, nowMs) : null;
  const reminderDeadline = reminder?.action === 'skipped' ? reminder.dueAt : undefined;
  useEffect(() => {
    if (!reminderDeadline) return;
    const dueAt = Date.parse(reminderDeadline);
    let timer: number | undefined;
    const tick = () => {
      const now = Date.now();
      setNowMs(now);
      if (dueAt > now) timer = window.setTimeout(tick, Math.min(1000, dueAt - now));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [reminderDeadline]);

  const conversationLog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const log = conversationLog.current;
    if (log && detailTab === 'conversation') log.scrollTop = log.scrollHeight;
  }, [selected?.conversation_id, selected?.messages.length, detailTab]);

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
      setOperatorDrafts((previous) => ({ ...previous, [selected.conversation_id]: '' }));
      notify('ok', 'Manual reply logged (simulated web chat).');
      await fetchAll(false);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Send failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleReminder = async () => {
    if (!selected || getReminderAction(selected, Date.now()).action === 'skipped') return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${selected.conversation_id}/reminder`, {
        method: 'POST',
      });
      const data = (await res.json()) as { action?: string; reason?: string; error?: string; case?: SafeCase };
      if (!res.ok) throw new Error(data.error || 'Could not update the reminder.');
      if (data.action === 'sent_reminder') notify('ok', 'Reminder sent (1 of 1 allowed).');
      else if (data.action === 'handed_to_ops') notify('ok', 'Reminder limit reached — case handed to ops.');
      else {
        const refreshed = data.case ? getReminderAction(data.case, Date.now()) : null;
        notify('err', refreshed?.action === 'skipped' ? describeReminder(refreshed, Date.now()) : 'Follow-up is unavailable. Refresh the case and try again.');
      }
      await fetchAll(false);
    } catch (error) {
      notify('err', error instanceof Error ? error.message : 'Could not update the reminder.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTestCase = async () => {
    const created = await sandboxCreate.create({
      reason_code: testReason, language: testLang, customer_name: testName.trim() || 'Test Customer',
    });
    if (!created) return;
    setShowCreateTestModal(false);
    setAllCases((cases) => cases.some((c) => c.conversation_id === created.conversation_id) ? cases : [created, ...cases]);
    setQueueFilters(initialQueue);
    setSelectedId(created.conversation_id);
    setDetailTab('conversation');
    void fetchAll(false);
    notify('ok', `Created test case ${created.awb} in the TMS sandbox.`);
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
          max_pages: pollPages,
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

  const caseWorkspace = selected && (
        <div className={wideWorkspace ? "min-w-0" : "fixed inset-0 z-40 flex justify-end"}>
          {!wideWorkspace && <button
            className="flex-1 bg-slate-900/45 motion-safe:animate-[dellosBackdropIn_160ms_ease-out]"
            onClick={closeCase}
            aria-label="Close case panel"
            tabIndex={-1}
          />}
          <aside
            ref={drawerRef}
            id="selected-case"
            role={wideWorkspace ? 'region' : 'dialog'}
            aria-modal={wideWorkspace ? undefined : true}
            aria-labelledby="workspace-heading"
            className={wideWorkspace
              ? 'ops-surface flex min-h-[540px] flex-col overflow-hidden'
              : 'flex h-dvh w-full max-w-[640px] flex-col overflow-y-auto bg-white shadow-2xl motion-safe:animate-[dellosSlideIn_200ms_ease-out]'}
          >
            <header className="case-workspace-header shrink-0" key={`header-${selected.conversation_id}`}>
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <h2 ref={workspaceHeading} id="workspace-heading" tabIndex={-1} className="rounded text-lg font-semibold tracking-tight text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600">{selected.awb}</h2>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${(STATUS_META[selected.status] ?? STATUS_META.OPEN).cls}`}>
                    {selected.human_takeover && !selected.opted_out ? 'Human takeover' : (STATUS_META[selected.status] ?? STATUS_META.OPEN).label}
                  </span>
                </div>
                <p className="text-sm font-medium text-slate-700">Courier reported: {REASON_LABELS[selected.reason_code] ?? selected.reason_code}</p>
                {selected.timeline.some((event) => event.event === 'COURIER_REASON_DISPUTED') && (
                  <p className="mt-1 text-xs text-amber-800">Customer disputed the reported issue. Ops verification requested.</p>
                )}
                <p className="mt-1 text-xs text-slate-600">{selected.brand} · {selected.address?.city || 'City unavailable'} · Attempt {selected.attempt_no} · {LANG_LABELS[selected.language] || selected.language}</p>
              </div>
              <button type="button" onClick={closeCase} className="ops-icon-button" aria-label="Close case workspace">
                <X className="size-4" aria-hidden="true" />
              </button>
            </header>

            {/* Action Bar */}
            <div className="case-workspace-actions">
              {selected.human_takeover ? (
                <button
                  disabled={busy || selected.opted_out}
                  onClick={() => void handleTakeover(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <UserCheck className="h-3.5 w-3.5" /> Resume automation
                </button>
              ) : (
                <button
                  disabled={busy || selected.opted_out}
                  onClick={() => void handleTakeover(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  <Hand className="h-3.5 w-3.5" /> Take over
                </button>
              )}
              <button
                disabled={busy || reminder?.action === 'skipped'}
                onClick={() => void handleReminder()}
                aria-describedby={reminderNote ? 'case-reminder-note' : undefined}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <Bell className="h-3.5 w-3.5" />
                {selected.reminder_sent ? 'Hand off to ops' : 'Send reminder'}
              </button>
              <Link
                href={`/chat?caseId=${selected.conversation_id}`}
                className="ops-primary ml-auto"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Customer chat
              </Link>
              {reminderNote && <p id="case-reminder-note" className="basis-full text-xs text-slate-600">{reminderNote}</p>}
            </div>

            <div className="case-evidence" key={`evidence-${selected.conversation_id}`}>
              <div className={`case-next-step ${requiresAttention ? 'case-next-step-priority' : ''}`}>
                <div>
                  <span className="case-evidence-label">{requiresAttention ? "Ops attention · Next step" : "Next step"}</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-950">{nextCaseStep(selected)}</p>
                </div>
              </div>
              <div className="case-evidence-grid">
                <Evidence label={selected.pending_action ? 'Proposed action' : 'Customer request'} value={requestEvidence(selected)} />
                <Evidence label="Customer confirmation" value={customerConfirmation?.label} tone={customerConfirmation?.tone} />
                <Evidence label="Latest TMS write" value={tmsResult?.label} tone={tmsResult?.tone}
                  detail={source === 'Unknown' ? undefined : source} />
                <Evidence label="Final delivery" value={selected.final_delivery_status === 'DELIVERED' ? 'Delivered' : selected.final_delivery_status === 'RTO' ? 'Returned to origin' : 'Awaiting delivery evidence'} tone={selected.final_delivery_status === 'DELIVERED' ? 'ok' : selected.final_delivery_status === 'RTO' ? 'warn' : 'muted'} />
              </div>
            </div>

            {/* Detail Tabs */}
            <div role="group" aria-label="Case sections" className="case-workspace-tabs">
              {(
                [
                  { key: 'conversation', label: `Conversation (${selected.messages.length})` },
                  { key: 'timeline', label: `Activity timeline (${selected.timeline.length})` },
                  { key: 'details', label: 'Shipment details' },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={detailTab === t.key}
                  onClick={() => setDetailTab(t.key)}
                  className={`border-b-2 px-3 py-2.5 font-medium transition ${
                    detailTab === t.key
                      ? 'border-blue-700 text-blue-800'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Tab Body */}
            {detailTab === 'conversation' && (
              <div key={`conversation-${selected.conversation_id}`} className="flex min-h-[230px] flex-1 flex-col motion-safe:animate-[dellosFadeIn_170ms_ease-out]">
                <div ref={conversationLog} role="log" aria-label="Case conversation" className="max-h-80 flex-1 space-y-2.5 overflow-y-auto bg-slate-50/80 p-4">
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
                                ? 'rounded-tr-sm border border-amber-200 bg-amber-50 text-amber-950'
                                : 'rounded-tr-sm bg-blue-950 text-white'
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
                            <span>{formatIst(m.at, true)}</span>
                          </div>
                          <p className="whitespace-pre-wrap break-words">{m.text}</p>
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
                      aria-label="Operator reply"
                      onChange={(e) => setOperatorDrafts((previous) => ({ ...previous, [selected.conversation_id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleSendOperator();
                      }}
                      disabled={selected.opted_out || busy}
                      placeholder={
                        selected.opted_out
                          ? 'Blocked — customer sent STOP'
                          : 'Write a manual operator reply (promise guard active)'
                      }
                      className="ops-field min-w-0 flex-1 disabled:opacity-50"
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
              <div className="max-h-[420px] flex-1 overflow-y-auto p-4 motion-safe:animate-[dellosFadeIn_170ms_ease-out] sm:p-5">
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
                          <span className="text-[10px] tabular-nums text-slate-600">{formatIst(ev.at)}</span>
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
              <div className="max-h-[460px] flex-1 space-y-4 overflow-y-auto p-4 text-xs motion-safe:animate-[dellosFadeIn_170ms_ease-out] sm:p-5">
                <div className="grid grid-cols-2 gap-3">
                  <DetailBox label="AWB" value={selected.awb} mono />
                  <DetailBox label="NDR ID" value={selected.ndr_id} mono />
                  <DetailBox label="Brand" value={selected.brand} />
                  <DetailBox label="Issue" value={REASON_LABELS[selected.reason_code] || selected.reason_code} />
                  <DetailBox label="Payment mode" value={selected.payment_mode} />
                  <DetailBox label="COD amount" value={formatInr(selected.cod_amount)} />
                  <DetailBox label="Delivery attempts" value={`${selected.attempt_no}`} />
                  <DetailBox label="Language" value={LANG_LABELS[selected.language] || selected.language} />
                  <DetailBox label="Masked phone" value={selected.customer_phone_masked} mono />
                  <DetailBox label="City" value={selected.address?.city || '—'} />
                  <DetailBox label="Rule checks" value={deriveValidationSummary(selected).label} />
                  <DetailBox label="Latest resolution source" value={resolutionSource(selected)} />
                  {selected.timeline.some((event) => event.event === 'OPERATOR_MSG_SENT') && (
                    <DetailBox label="Operations activity" value="Operations agent sent a simulated reply" />
                  )}
                  <DetailBox label="Created" value={formatIst(selected.created_at)} />
                  <DetailBox label="Case age" value={Number.isFinite(Date.parse(selected.created_at))
                    ? formatDuration(Math.max(0, nowMs - Date.parse(selected.created_at))) : 'Unavailable'} />
                  <DetailBox label="First simulated message · 30m target" value={formatOutreach(selected, nowMs)} />
                  <DetailBox label="TMS status" value={selected.tms_status || 'NDR'} />
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h3 className="font-semibold text-slate-800">TMS write audit</h3>
                  {selected.last_write_outcome ? (
                    <dl className="mt-2 space-y-1 text-slate-600">
                      <div className="flex justify-between gap-2">
                        <dt>Action</dt>
                        <dd><code className="font-mono text-slate-900">{ACTION_LABELS[selected.last_write_outcome.action] || selected.last_write_outcome.action}</code></dd>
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
                    <strong>Recorded next attempt:</strong> {selected.tms_next_attempt.date} ({selected.tms_next_attempt.slot})
                  </div>
                )}
                {selected.tms_payment_link && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                    <div className="font-semibold">Simulated payment link (sandbox)</div>
                    <code className="break-all font-mono text-[11px]">{selected.tms_payment_link}</code>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 p-3 text-[11px] text-slate-500">
                  <div><strong>Modeled case cost:</strong> {formatInr(selected.estimated_cost_inr)} (estimate)</div>
                  <div className="mt-0.5"><strong>LLM calls:</strong> {selected.llm_calls} ({selected.llm_tokens_in + selected.llm_tokens_out} tokens)</div>
                  {selected.handoff_summary && <div className="mt-1 text-slate-700"><strong>Summary:</strong> {selected.handoff_summary}</div>}
                </div>
              </div>
            )}
          </aside>
        </div>
      );

  return (
    <div className="flex min-h-screen overflow-x-clip text-slate-900">
      {/* Deep Navy Sidebar Rail */}
      <aside className="ops-nav sticky top-0 hidden h-dvh w-[184px] shrink-0 self-start flex-col text-slate-300 lg:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-white/10 px-4">
          <div className="ops-brand-mark">
            D
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight text-white">DellOS</div>
            <div className="text-[10px] font-medium text-teal-300/85">NDR Rescue Control</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2.5 text-[13px] font-medium">
          <div aria-current="page" className="ops-nav-current flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-white">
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
        <header className="ops-topbar sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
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
                  <h1 className="text-xl font-semibold tracking-tight text-slate-950 sm:text-2xl">Delivery exceptions</h1>
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                    Sandbox Demo (no login)
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Track customer replies and transport updates in this sandbox.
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
                          setPollError(null);
                          setShowPollModal(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-slate-800 hover:bg-teal-50 hover:text-teal-900"
                      >
                        <Plus className="h-3.5 w-3.5 text-teal-600" />
                        <span>
                          <span className="block">Fetch from TMS</span>
                          <span className="block text-[10px] font-normal text-slate-500">Import from your sandbox tenant</span>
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

              <button onClick={() => setShowCreateTestModal(true)} className="ops-secondary">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Create test case
              </button>
              <button type="button" className="ops-primary" aria-disabled={loading || examplesLoading}
                aria-describedby={examplesError ? 'examples-error' : undefined}
                onClick={() => {
                  if (loading || examplesLoading) return;
                  if (examplesLoaded) openQueue({ view: 'all' });
                  else void loadExamples();
                }}>
                <Layers3 className="size-4" aria-hidden="true" />
                {examplesLoading ? 'Loading examples…' : examplesLoaded ? 'Browse cases' : examplesError ? 'Retry loading examples' : 'Load sandbox examples'}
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

        <main className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-1 flex-col gap-4 px-3 py-4 sm:px-6 sm:py-6">
          {examplesLoading && <p role="status" className="ops-inline-note">Reading up to six records from an isolated mock TMS tenant. This may take a few seconds.</p>}
          {examplesError && <p role="alert" id="examples-error" className="ops-inline-note ops-inline-error">{examplesError}</p>}
          {caseLinkUnavailable && <p role="status" className="ops-inline-note">This case link is unavailable in this sandbox session.</p>}
          {showGuide && (
            <section className="judge-guide" aria-labelledby="judge-guide-title">
              <div>
                <h2 id="judge-guide-title">Try a delivery exception</h2>
                <ol>
                  <li>Load sandbox examples and open a case.</li>
                  <li>Use <strong>Customer chat</strong> to reply and confirm an action.</li>
                  <li>Return to check <strong>Timeline</strong> and the TMS result.</li>
                </ol>
                <p>One example starts in human takeover. Choose a waiting case to try automation.</p>
              </div>
              <button type="button" className="ops-icon-button" onClick={dismissGuide} aria-label="Dismiss first-visit guide">
                <X className="size-4" aria-hidden="true" />
              </button>
            </section>
          )}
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

          <section aria-labelledby="metrics-heading" className="ops-overview space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="metrics-heading" className="text-sm font-semibold text-slate-900">Session overview</h2>
            </div>
            <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <KpiCard
              label="Simulated outreach"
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
              definition="Cases with at least one simulated outbound agent or operator message."
              icon={<Send className="h-3.5 w-3.5 text-sky-700" />}
              accent="sky"
            />
            <KpiCard
              label="Conversations resolved"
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
                  ? metrics.median_time_to_resolve_minutes < 1 ? '<1 min' : `${metrics.median_time_to_resolve_minutes} min`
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
          </div>
          </section>
          <RecoveryFlowHero counts={stageCounts} total={allCases.length} loading={loading} activeStage={queueFilters.stage}
            onSelectStage={selectRecoveryStage} />
          {!loading && allCases.length > 0 && (
            <div className="ops-triage-grid">
              <section aria-labelledby="attention-heading" className="ops-triage-panel ops-triage-attention">
                <div className="min-w-0">
                  <h2 id="attention-heading"><AlertTriangle className="size-4" aria-hidden="true" /> Needs attention</h2>
                  <p>{attentionCount ? `${attentionCount} ${attentionCount === 1 ? 'case needs' : 'cases need'} ops review` : 'No active cases need ops review'}</p>
                </div>
                {attentionCount > 0 && <button type="button" className="queue-filter"
                  aria-pressed={queueFilters.view === 'attention'} onClick={() => openQueue({ view: 'attention' })}>Review cases</button>}
              </section>
              <section aria-labelledby="city-heading" className="ops-triage-panel ops-triage-cities">
                <div className="min-w-0">
                  <h2 id="city-heading">Cases by city</h2>
                  <p>{activeCities.length > 0 ? 'Active queue' : 'No active cases with a recorded city'}</p>
                </div>
                {activeCities.length > 0 && (
                  <div role="group" aria-label="Open active cases by city" className="ops-city-list">
                    {activeCities.map(({ key, label, active }) => (
                      <button type="button" key={key} className="queue-filter"
                        aria-pressed={queueFilters.view === 'active' && queueFilters.city === key}
                        onClick={() => openQueue({ city: key })}>
                        {label} <span>{active}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          <div className={wideWorkspace && allCases.length > 0 ? 'ops-workbench' : 'min-w-0'}>
            <ExceptionQueue cases={allCases} filters={queueFilters} changeFilters={changeFilters}
              selectedId={selectedId} loading={loading} loadError={loadError} now={nowMs}
              onOpen={openCase} onCreate={() => setShowCreateTestModal(true)} onLoadExamples={loadExamples}
              loadingExamples={examplesLoading} examplesFailed={Boolean(examplesError)} />
            {wideWorkspace && allCases.length > 0 && (caseWorkspace ?? (
              <section className="ops-surface case-workspace-placeholder" aria-labelledby="workspace-placeholder">
                <div className="rounded-xl bg-blue-50 p-3 text-blue-700"><MessageSquare className="size-6" aria-hidden="true" /></div>
                <h2 id="workspace-placeholder" className="text-base font-semibold text-slate-900">Choose a case</h2>
                <p className="max-w-xs text-sm leading-relaxed text-slate-600">Open a shipment to review the customer’s reply, take over or verify a TMS update.</p>
              </section>
            ))}
          </div>
          {(!wideWorkspace || !allCases.length) && caseWorkspace}

          {issueBreakdown.length > 0 && <IssueBreakdown items={issueBreakdown} activeReason={queueFilters.issue}
            reasonLabels={REASON_LABELS} onSelectReason={(issue) => openQueue(issue ? { issue, view: 'all' } : {})} />}

        </main>
      </div>

      {/* Create Test Case Modal (Sandbox NDR) */}
      {showCreateTestModal && (
        <Modal title="Create test case (TMS sandbox)" onClose={() => setShowCreateTestModal(false)} closeDisabled={sandboxCreate.creating}>
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
              The mock TMS assigns Wakefit and the shipment city. Import cases from a disposable tenant to work with other recorded cities or brands.
            </div>
            <fieldset className="space-y-3" disabled={sandboxCreate.creating || sandboxCreate.failure?.check}>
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
            </fieldset>
            {sandboxCreate.creating && <p role="status" className="text-slate-600">Creating an isolated mock TMS case…</p>}
            {sandboxCreate.failure && <p role="alert" id="sandbox-create-error" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 leading-relaxed text-rose-900">{sandboxCreate.failure.text}</p>}
            <button
              type="button"
              aria-describedby={sandboxCreate.failure ? 'sandbox-create-error' : undefined}
              disabled={sandboxCreate.creating}
              onClick={() => void handleCreateTestCase()}
              className="w-full rounded-lg bg-slate-900 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {sandboxCreate.creating ? 'Creating test case…' : sandboxCreate.failure?.check ? 'Check previous attempt' : sandboxCreate.failure ? 'Retry creation' : 'Create test case'}
            </button>
          </div>
        </Modal>
      )}

      {/* Fetch from TMS Modal */}
      {showPollModal && (
        <Modal title="Fetch open NDRs from TMS" onClose={() => { setShowPollModal(false); setPollApiKey(''); setPollError(null); }} closeDisabled={busy}>
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">
              Use a disposable key issued by the mock TMS tenant. Imported cases belong to this browser session. A retry keeps cases already imported.
            </p>
            <label className="block">
              <span className="font-medium text-slate-700">TMS API key</span>
              <input
                type="password"
                value={pollApiKey}
                onChange={(e) => { setPollApiKey(e.target.value); setPollError(null); }}
                disabled={busy}
                placeholder="Disposable sandbox key"
                autoComplete="off"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
              />
            </label>
            <label className="block">
              <span className="font-medium text-slate-700">Pages to fetch</span>
              <select className="ops-field mt-1 w-full" value={pollPages} disabled={busy} onChange={(e) => setPollPages(Number(e.target.value))}>
                <option value={1}>1 page · up to 20 cases</option>
                <option value={2}>2 pages · up to 40 cases</option>
                <option value={5}>5 pages · up to 100 cases</option>
              </select>
            </label>
            {busy && <p role="status">Reading open cases from the mock TMS…</p>}
            {pollError && (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
                {pollError}
              </div>
            )}
            <button
              disabled={busy || !pollApiKey.trim()}
              onClick={() => void handlePollTms()}
              className="w-full rounded-lg bg-slate-900 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Fetching from TMS…' : pollError ? 'Retry import' : 'Fetch open NDRs'}
            </button>
          </div>
        </Modal>
      )}

      {/* Brand Rules Modal */}
      {showBrandModal && (
        <Modal title="Brand rules" onClose={() => setShowBrandModal(false)} wide>
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">
              Every brand follows the same STOP, redaction, promise, reminder and delivery validation rules.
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
                Last verified: {healthCheckedAt ? formatIst(healthCheckedAt) : '—'}
              </p>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

function Evidence({ label, value, detail, tone = 'muted' }: {
  label: string; value?: string; detail?: string; tone?: 'ok' | 'warn' | 'err' | 'muted';
}) {
  return (
    <div className={`case-evidence-tile case-evidence-${tone}`}>
      <span className="case-evidence-label">{label}</span>
      <p className="mt-0.5 break-words text-xs font-semibold">{value}</p>
      {detail && <p className="mt-1 break-words text-[11px] leading-snug">{detail}</p>}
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
      className={`dellos-card flex items-center justify-between gap-2 rounded-xl border border-slate-200/90 border-l-[3px] bg-white px-3 py-2.5 transition motion-safe:duration-200 motion-safe:hover:-translate-y-px hover:border-slate-300 ${accentBorder}`}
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
        <div className={`mt-0.5 break-words text-lg font-bold leading-tight tracking-tight tabular-nums sm:text-xl ${muted ? 'text-slate-500' : 'text-[#0f1f3d]'}`}>
          {value}
        </div>
        <div className="mt-0.5 text-[11px] text-slate-500">{meta}</div>
      </div>
      <span aria-hidden="true" className={`hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 xl:flex ${iconWell}`}>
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

function useDialogFocus<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () => [...panel.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
    )].filter((el) => el.getClientRects().length);
    focusable()[0]?.focus({ preventScroll: true });
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      const active = document.activeElement;
      if (event.shiftKey ? active === first : active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    panel.addEventListener('keydown', keepFocus);
    return () => {
      panel.removeEventListener('keydown', keepFocus);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}

function Modal({
  title,
  onClose,
  children,
  wide,
  closeDisabled = false,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  closeDisabled?: boolean;
}) {
  const dialogRef = useDialogFocus<HTMLDivElement>(true);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full rounded-xl border border-slate-200 bg-white shadow-xl motion-safe:animate-[dellosFadeIn_160ms_ease-out] ${wide ? 'max-w-2xl' : 'max-w-md'}`}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <button
            onClick={onClose}
            disabled={closeDisabled}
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
