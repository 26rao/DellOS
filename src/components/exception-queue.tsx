'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, CircleAlert, ClipboardList, Inbox, Plus, Search, SlidersHorizontal } from 'lucide-react';
import type { ConversationCase } from '@/lib/types';
import { awaitingFirstOutreach, getCaseCities, getCaseQueue, isCaseHistory, isCaseWaiting, needsCaseAttention, type QueueFilters } from '@/lib/work-queue';
import { RECOVERY_STAGES } from '@/lib/stages';
import { outreachEvidence } from '@/lib/case-evidence';
import { LANG_LABELS, REASON_LABELS, STATUS_META } from './case-status';

type CaseRow = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;
const pageSize = 8;

export function nextCaseStep(c: CaseRow): string {
  if (c.opted_out) return 'Customer opted out. Outbound messages are blocked.';
  if (c.human_takeover) return 'Continue in operator chat.';
  if (c.status === 'ACTION_UNCERTAIN') return 'Verify the shipment in TMS before retrying.';
  if (c.pending_action) return 'Wait for the customer to confirm.';
  return c.next_recommended_action || (isCaseHistory(c) ? 'Review the recorded outcome.' : 'Review the delivery exception.');
}

function getOutreachStatus(c: CaseRow, now: number): string | null {
  if (!awaitingFirstOutreach(c)) return null;
  const { dueAt: deadline } = outreachEvidence(c);
  if (deadline === null) return 'Outreach target unavailable';
  if (deadline <= now) return 'First outreach overdue';
  return `First outreach due in ${Math.max(1, Math.ceil((deadline - now) / 60_000))}m`;
}

export function ExceptionQueue({
  cases, filters, changeFilters, selectedId, loading, loadError, now, onOpen, onCreate,
}: {
  cases: CaseRow[];
  filters: QueueFilters;
  changeFilters: (value: Partial<QueueFilters>) => void;
  selectedId: string | null;
  loading: boolean;
  loadError: string | null;
  now: number;
  onOpen: (id: string, trigger: HTMLButtonElement, keyboard: boolean) => void;
  onCreate: () => void;
}) {
  const [cursor, setCursor] = useState({ key: '', page: 1 });
  const filterKey = JSON.stringify(filters);
  useEffect(() => setCursor({ key: filterKey, page: 1 }), [filterKey]);
  const visible = useMemo(() => getCaseQueue(cases, filters, now), [cases, filters, now]);
  const counts = useMemo(() => ({
    history: cases.filter(isCaseHistory).length,
    attention: cases.filter(needsCaseAttention).length,
    waiting: cases.filter(isCaseWaiting).length,
  }), [cases]);
  const history = filters.view === 'history';
  const cities = useMemo(() => getCaseCities(cases), [cases]);
  const brands = useMemo(() => [...new Set(cases.map((c) => c.brand))].sort(), [cases]);
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const page = Math.min(pages, cursor.key === filterKey ? cursor.page : 1);
  const start = (page - 1) * pageSize;
  const matching = visible.slice(start, start + pageSize);
  const hasFilters = Boolean(filters.query.trim() || filters.issue || filters.language || filters.brand || filters.city || filters.stage || filters.view === 'attention' || filters.view === 'waiting' || filters.sort !== 'priority');
  const reset = () => changeFilters({ query: '', issue: '', language: '', brand: '', city: '', stage: null, sort: 'priority', view: history ? 'history' : 'active' });
  const switchView = (view: QueueFilters['view']) => changeFilters({ view, stage: null });
  const stageLabel = RECOVERY_STAGES.find((stage) => stage.key === filters.stage)?.label;

  return (
    <section aria-labelledby="queue-title" className="ops-surface case-queue min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-4 sm:px-5">
        <div>
          <h2 id="queue-title" tabIndex={-1} className="flex items-center gap-2 text-base font-semibold tracking-tight text-slate-950">
            <ClipboardList className="size-4 text-blue-700" aria-hidden="true" /> Case queue
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {history ? 'Closed conversations and recorded outcomes.' : 'Cases requiring attention appear first.'}
          </p>
        </div>
        <div role="group" aria-label="Queue view" className="flex rounded-lg bg-slate-100 p-1">
          <button type="button" aria-pressed={!history} onClick={() => switchView('active')} className="queue-view">
            Active <span>{cases.length - counts.history}</span>
          </button>
          <button type="button" aria-pressed={history} onClick={() => switchView('history')} className="queue-view">
            History <span>{counts.history}</span>
          </button>
        </div>
      </div>

      {(cases.length > 0 || loading || hasFilters) && (
        <div className="space-y-2.5 border-y border-slate-200 bg-slate-50/75 px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-40 flex-1">
              <span className="sr-only">Search cases</span>
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-500" aria-hidden="true" />
              <input type="search" value={filters.query} onChange={(e) => changeFilters({ query: e.target.value })}
                placeholder="Search AWB, brand, customer…" className="ops-field ops-field-search w-full" />
            </label>
            <label className="relative">
              <span className="sr-only">Sort cases</span>
              <ArrowDownWideNarrow className="pointer-events-none absolute left-2.5 top-3 size-3.5 text-slate-500" aria-hidden="true" />
              <select value={filters.sort} onChange={(e) => changeFilters({ sort: e.target.value as QueueFilters['sort'] })} className="ops-field ops-field-sort">
                <option value="priority">{history ? 'Latest outcome' : 'Priority first'}</option>
                <option value="recent">Recently updated</option>
                <option value="oldest">Oldest first</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal className="hidden size-4 text-slate-500 sm:block" aria-hidden="true" />
            <select value={filters.issue} onChange={(e) => changeFilters({ issue: e.target.value })} aria-label="Filter by issue" className="ops-field">
              <option value="">All issues</option>
              {Object.entries(REASON_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <select value={filters.language} onChange={(e) => changeFilters({ language: e.target.value })} aria-label="Filter by language" className="ops-field">
              <option value="">All languages</option>
              {Object.entries(LANG_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <select value={filters.brand} onChange={(e) => changeFilters({ brand: e.target.value })} aria-label="Filter by brand" className="ops-field">
              <option value="">All brands</option>
              {brands.map((brand) => <option key={brand}>{brand}</option>)}
            </select>
            {cities.length > 0 && (
              <select value={filters.city} onChange={(e) => changeFilters({ city: e.target.value })} aria-label="Filter by city" className="ops-field">
                <option value="">All cities</option>
                {cities.map((city) => <option key={city.key} value={city.key}>{city.label}</option>)}
              </select>
            )}
            {hasFilters && <button type="button" onClick={reset} className="ops-link px-1.5">Reset filters</button>}
          </div>
          {(!history || stageLabel) && (
            <div role="group" aria-label="Work filters" className="flex flex-wrap items-center gap-2">
              {!history && (
                <>
                  <button type="button" aria-pressed={filters.view === 'attention'} onClick={() => switchView(filters.view === 'attention' ? 'active' : 'attention')} className="queue-filter">
                    <CircleAlert className="size-3.5 text-amber-700" aria-hidden="true" /> Needs attention <span>{counts.attention}</span>
                  </button>
                  <button type="button" aria-pressed={filters.view === 'waiting'} onClick={() => switchView(filters.view === 'waiting' ? 'active' : 'waiting')} className="queue-filter">
                    Waiting <span>{counts.waiting}</span>
                  </button>
                </>
              )}
              {stageLabel && <button type="button" onClick={() => changeFilters({ stage: null })} className="queue-filter" aria-label={`Remove ${stageLabel} stage filter`}>{stageLabel} ×</button>}
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div aria-busy="true" className="space-y-2 px-5 py-4">
          {[0, 1, 2].map((n) => <div key={n} className="h-16 rounded-lg bg-slate-100" />)}
          <p role="status" className="text-xs text-slate-600">Loading cases…</p>
        </div>
      ) : !matching.length ? (
        <div className="px-5 py-11 text-center sm:py-14">
          <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-blue-50 text-blue-700">
            <Inbox className="size-6" aria-hidden="true" />
          </div>
          <h3 className="text-sm font-semibold text-slate-950">
            {loadError ? 'Queue unavailable' : !cases.length ? 'No cases yet' : hasFilters ? 'No cases match these filters' : history ? 'No resolved cases yet' : 'Active queue is clear'}
          </h3>
          <p className="mx-auto mt-1.5 max-w-xs text-xs leading-relaxed text-slate-600">
            {loadError ? 'Refresh the console to load cases.' : !cases.length ? 'Create a disposable case, reply in Customer chat, then open its activity timeline and TMS result.' : hasFilters ? 'Reset filters to see this queue again.' : history ? 'Closed conversations appear here.' : 'Review completed conversations in History.'}
          </p>
          {!loadError && !cases.length && <button type="button" onClick={onCreate} className="ops-primary mt-4"><Plus className="size-4" aria-hidden="true" /> Create test case</button>}
          {cases.length > 0 && !hasFilters && !history && <button type="button" onClick={() => switchView('history')} className="ops-link mt-3">View history</button>}
        </div>
      ) : (
        <ul aria-label={history ? 'Resolved case history' : 'Active delivery cases'} key={`${filterKey}|${page}`} className="divide-y divide-slate-100 motion-safe:animate-[dellosFadeIn_170ms_ease-out]">
          {matching.map((c) => {
            const status = STATUS_META[c.status] ?? STATUS_META.OPEN;
            const latest = c.messages.findLast((message) => message.role === 'customer');
            const active = c.conversation_id === selectedId;
            const needsAttention = needsCaseAttention(c);
            return (
              <li key={c.conversation_id}>
                <button type="button" data-case-id={c.conversation_id} aria-label={`Open case ${c.awb}`} aria-pressed={active} aria-controls={active ? 'selected-case' : undefined}
                  onClick={(e) => onOpen(c.conversation_id, e.currentTarget, e.detail === 0)}
                  className={`queue-case ${active ? 'queue-case-selected' : ''}`}>
                  <span className="queue-identity min-w-0">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-950">
                      {c.awb}
                      {needsAttention && <CircleAlert className="size-3.5 text-amber-700" aria-label="Needs attention" />}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-slate-600">{c.brand} · {REASON_LABELS[c.reason_code] ?? c.reason_code}{c.address?.city?.trim() ? ` · ${c.address.city.trim()}` : ''}</span>
                  </span>
                  <span className={`queue-status justify-self-start rounded-full border px-2 py-0.5 text-[11px] font-semibold ${status.cls}`}>
                    {c.human_takeover && !c.opted_out ? 'Human takeover' : status.label}
                  </span>
                  <span className="queue-action min-w-0">
                    <span className="block text-xs leading-relaxed text-slate-700">{nextCaseStep(c)}</span>
                    {(getOutreachStatus(c, now) || latest) && <span className="mt-0.5 block truncate text-[11px] text-slate-600">
                      {getOutreachStatus(c, now) ?? `Customer: ${latest?.text}`}
                    </span>}
                  </span>
                  <ChevronRight className="queue-chevron size-4 text-slate-500" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {visible.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5 text-xs text-slate-600 sm:px-5">
          <span role="status">Showing {start + 1}–{start + matching.length} of {visible.length}</span>
          {pages > 1 && (
            <nav className="flex items-center gap-1.5" aria-label="Case pages">
              <button type="button" disabled={page === 1} aria-label="Previous page" className="ops-icon-button" onClick={() => setCursor({ key: filterKey, page: page - 1 })}><ChevronLeft className="size-4" /></button>
              <span>Page {page} of {pages}</span>
              <button type="button" disabled={page === pages} aria-label="Next page" className="ops-icon-button" onClick={() => setCursor({ key: filterKey, page: page + 1 })}><ChevronRight className="size-4" /></button>
            </nav>
          )}
        </div>
      )}
    </section>
  );
}
