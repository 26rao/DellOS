'use client';

import {
  AlertTriangle,
  CheckCircle2,
  MessageSquareText,
  PackageX,
  Send,
  X,
} from 'lucide-react';
import { RECOVERY_STAGES, type RecoveryStageKey } from '@/lib/stages';

const STAGE_THEME: Record<
  RecoveryStageKey,
  {
    icon: React.ComponentType<{ className?: string }>;
    accentText: string;
    iconBg: string;
    activeRing: string;
    glowBg: string;
    sublabel: string;
  }
> = {
  failed_delivery: {
    icon: PackageX,
    accentText: 'text-sky-300',
    iconBg: 'bg-sky-400/15 text-sky-300 ring-sky-400/30',
    activeRing: 'ring-2 ring-sky-400 border-sky-400/80 bg-sky-400/15',
    glowBg: 'from-sky-500/15 to-transparent',
    sublabel: 'Ingested NDRs',
  },
  simulated_outreach: {
    icon: Send,
    accentText: 'text-cyan-300',
    iconBg: 'bg-cyan-400/15 text-cyan-300 ring-cyan-400/30',
    activeRing: 'ring-2 ring-cyan-400 border-cyan-400/80 bg-cyan-400/15',
    glowBg: 'from-cyan-500/15 to-transparent',
    sublabel: 'Sim outbound',
  },
  customer_replied: {
    icon: MessageSquareText,
    accentText: 'text-amber-300',
    iconBg: 'bg-amber-400/15 text-amber-300 ring-amber-400/30',
    activeRing: 'ring-2 ring-amber-400 border-amber-400/80 bg-amber-400/15',
    glowBg: 'from-amber-500/15 to-transparent',
    sublabel: 'Recorded replies',
  },
  tms_confirmed: {
    icon: CheckCircle2,
    accentText: 'text-teal-300',
    iconBg: 'bg-teal-400/15 text-teal-300 ring-teal-400/30',
    activeRing: 'ring-2 ring-teal-300 border-teal-300 bg-teal-400/20',
    glowBg: 'from-teal-400/20 to-transparent',
    sublabel: 'Not delivered',
  },
  needs_attention: {
    icon: AlertTriangle,
    accentText: 'text-rose-300',
    iconBg: 'bg-rose-400/15 text-rose-300 ring-rose-400/30',
    activeRing: 'ring-2 ring-rose-400 border-rose-400 bg-rose-500/20',
    glowBg: 'from-rose-500/20 to-transparent',
    sublabel: 'Ops / dispute',
  },
};

export function RecoveryFlowHero({
  counts,
  total,
  loading,
  activeStage,
  onSelectStage,
}: {
  counts: Record<RecoveryStageKey, number>;
  total: number;
  loading: boolean;
  activeStage: RecoveryStageKey | null;
  onSelectStage: (stage: RecoveryStageKey | null) => void;
}) {
  const activeMeta = RECOVERY_STAGES.find((s) => s.key === activeStage);

  const renderNode = (stageKey: RecoveryStageKey, isBranch = false) => {
    const meta = RECOVERY_STAGES.find((s) => s.key === stageKey)!;
    const theme = STAGE_THEME[stageKey];
    const Icon = theme.icon;
    const count = counts[stageKey] ?? 0;
    const active = activeStage === stageKey;
    const isEmpty = total === 0;
    const pct = total > 0 ? Math.round((count / total) * 100) : null;

    return (
      <button
        key={stageKey}
        type="button"
        aria-pressed={active}
        title={meta.definition}
        onClick={() => onSelectStage(active ? null : stageKey)}
        className={`group relative overflow-hidden rounded-xl border p-3.5 text-left backdrop-blur-xs transition motion-safe:duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 ${
          active
            ? theme.activeRing
            : isBranch && count > 0
              ? 'border-rose-400/45 bg-rose-950/35 hover:border-rose-400/75 hover:bg-rose-950/50'
              : count > 0
                ? 'border-white/15 bg-white/[0.06] hover:-translate-y-0.5 hover:border-white/30 hover:bg-white/[0.11]'
                : 'border-white/10 bg-white/[0.03] opacity-75 hover:border-white/20 hover:opacity-100'
        }`}
      >
        <div className={`pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b ${theme.glowBg} opacity-70`} />
        <div className="relative flex items-start justify-between gap-2">
          <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ${theme.iconBg}`}>
            <Icon className="h-3.5 w-3.5" />
          </div>
          {pct !== null && (
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium tabular-nums text-slate-200">
              {pct}%
            </span>
          )}
        </div>
        <div className="relative mt-3">
          <div className="text-[11px] font-medium leading-tight text-slate-200">{meta.label}</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className={`text-2xl font-semibold leading-none tracking-tight tabular-nums ${isEmpty ? 'text-slate-400' : 'text-white'}`}>
              {count}
            </span>
            <span className={`text-[10px] font-medium ${theme.accentText}`}>{theme.sublabel}</span>
          </div>
        </div>
        <div className="relative mt-2.5 h-1 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full motion-safe:transition-[width] motion-safe:duration-500 ${
              stageKey === 'tms_confirmed'
                ? 'bg-teal-400'
                : stageKey === 'needs_attention'
                  ? 'bg-rose-400'
                  : stageKey === 'customer_replied'
                    ? 'bg-amber-400'
                    : 'bg-sky-400'
            }`}
            style={{ width: total > 0 && count > 0 ? `${Math.max(8, pct ?? 0)}%` : '0%' }}
          />
        </div>
      </button>
    );
  };

  // Connector lines animate ONLY when upstream stage has real cases (>0).
  const flow1 = counts.failed_delivery > 0 && counts.simulated_outreach > 0;
  const flow2 = counts.simulated_outreach > 0 && counts.customer_replied > 0;
  const flow3 = counts.customer_replied > 0 && counts.tms_confirmed > 0;
  const flowAttn = counts.needs_attention > 0;

  return (
    <div className="dellos-command-grid relative overflow-hidden rounded-2xl border border-[#1d3357] p-5 text-white shadow-[0_16px_40px_-20px_rgba(11,22,44,0.65)] xl:col-span-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-white">Recovery flow</h2>
            <span className="rounded-full border border-teal-400/30 bg-teal-400/10 px-2 py-0.5 text-[10px] font-medium text-teal-200">
              {total === 0 ? 'Waiting for cases' : `${total} active record${total === 1 ? '' : 's'}`}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-300/90">
            Click any stage to filter the queue below. Stages may overlap — TMS-confirmed does not mean delivered.
          </p>
        </div>

        {activeMeta && (
          <button
            type="button"
            onClick={() => onSelectStage(null)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300"
          >
            <span>Filtered: {activeMeta.label}</span>
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {loading ? (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl bg-white/10" />
          ))}
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          {/* Primary horizontal 4-stage pipeline with animated SVG connector paths */}
          <div className="relative">
            <svg
              aria-hidden="true"
              viewBox="0 0 800 40"
              preserveAspectRatio="none"
              className="pointer-events-none hidden h-5 w-full md:block"
            >
              <path
                d="M 100 20 C 160 20, 240 20, 300 20"
                fill="none"
                stroke={flow1 ? '#38bdf8' : 'rgba(148,163,184,0.28)'}
                strokeWidth="2"
                strokeDasharray="6 6"
                className={flow1 ? 'dellos-flow-active' : undefined}
              />
              <path
                d="M 300 20 C 360 20, 440 20, 500 20"
                fill="none"
                stroke={flow2 ? '#fbbf24' : 'rgba(148,163,184,0.28)'}
                strokeWidth="2"
                strokeDasharray="6 6"
                className={flow2 ? 'dellos-flow-active' : undefined}
              />
              <path
                d="M 500 20 C 560 20, 640 20, 700 20"
                fill="none"
                stroke={flow3 ? '#2dd4bf' : 'rgba(148,163,184,0.28)'}
                strokeWidth="2"
                strokeDasharray="6 6"
                className={flow3 ? 'dellos-flow-active' : undefined}
              />
              <circle cx="100" cy="20" r="3.5" fill={counts.failed_delivery > 0 ? '#38bdf8' : '#475569'} />
              <circle cx="300" cy="20" r="3.5" fill={counts.simulated_outreach > 0 ? '#22d3ee' : '#475569'} />
              <circle cx="500" cy="20" r="3.5" fill={counts.customer_replied > 0 ? '#fbbf24' : '#475569'} />
              <circle cx="700" cy="20" r="3.5" fill={counts.tms_confirmed > 0 ? '#2dd4bf' : '#475569'} />
            </svg>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-4">
              {renderNode('failed_delivery')}
              {renderNode('simulated_outreach')}
              {renderNode('customer_replied')}
              {renderNode('tms_confirmed')}
            </div>
          </div>

          {/* Escalation branch into Needs attention */}
          <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-12">
            <div className="hidden items-center gap-2 pl-4 text-[11px] text-slate-300/80 md:col-span-7 md:flex">
              <svg aria-hidden="true" viewBox="0 0 180 28" className="h-7 w-44 shrink-0">
                <path
                  d="M 8 2 C 8 22, 80 18, 174 18"
                  fill="none"
                  stroke={flowAttn ? '#fb7185' : 'rgba(148,163,184,0.28)'}
                  strokeWidth="2"
                  strokeDasharray="5 5"
                  className={flowAttn ? 'dellos-flow-active' : undefined}
                />
                <circle cx="174" cy="18" r="3.5" fill={flowAttn ? '#fb7185' : '#475569'} />
              </svg>
              <span>
                {total === 0
                  ? 'No data yet — use Fetch from TMS or Create test case to populate the flow.'
                  : flowAttn
                    ? 'Disputes, uncertain writes, handoffs, or human takeover route here.'
                    : 'No cases currently require manual escalation.'}
              </span>
            </div>
            <div className="md:col-span-5">{renderNode('needs_attention', true)}</div>
          </div>
        </div>
      )}
    </div>
  );
}

const DONUT_COLORS = ['#0d9488', '#0284c7', '#d97706', '#e11d48', '#475569'];

export function IssuesDonutCard({
  items,
  total,
  loading,
  activeReason,
  reasonLabels,
  onSelectReason,
}: {
  items: Array<{ reason: string; count: number; pct: number }>;
  total: number;
  loading: boolean;
  activeReason: string;
  reasonLabels: Record<string, string>;
  onSelectReason: (reason: string) => void;
}) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let offsetAcc = 0;

  const activeItem = items.find((i) => i.reason === activeReason);

  return (
    <div className="dellos-card flex flex-col rounded-2xl border border-slate-200/80 bg-white p-5 xl:col-span-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-slate-900">Delivery issues</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">Click a slice or label to filter.</p>
        </div>
        {activeReason && (
          <button
            type="button"
            onClick={() => onSelectReason('')}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            Clear <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {loading ? (
        <div className="my-4 flex items-center gap-4">
          <div className="h-28 w-28 shrink-0 animate-pulse rounded-full bg-slate-100" />
          <div className="flex-1 space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-4 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="my-4 flex flex-col items-center justify-center gap-3 py-2 text-center">
          <svg viewBox="0 0 140 140" className="h-28 w-28" aria-hidden="true">
            <circle cx="70" cy="70" r={radius} fill="none" stroke="#e2e8f0" strokeWidth="14" strokeDasharray="5 5" />
            <text x="70" y="67" textAnchor="middle" className="fill-slate-400 text-[18px] font-semibold">0</text>
            <text x="70" y="83" textAnchor="middle" className="fill-slate-400 text-[10px]">No data yet</text>
          </svg>
          <p className="text-[11px] text-slate-500">Issue distribution appears once NDR cases are loaded.</p>
        </div>
      ) : (
        <div className="my-auto flex flex-col items-center gap-4 py-4 sm:flex-row">
          <svg
            viewBox="0 0 140 140"
            className="h-28 w-28 shrink-0"
            role="img"
            aria-label="Delivery issue distribution donut chart"
          >
            <circle cx="70" cy="70" r={radius} fill="none" stroke="#f1f5f9" strokeWidth="16" />
            {items.map((item, idx) => {
              const frac = total > 0 ? item.count / total : 0;
              const segLen = Math.max(0, frac * circumference - (items.length > 1 ? 3 : 0));
              const dashOffset = -offsetAcc;
              offsetAcc += frac * circumference;
              const color = DONUT_COLORS[idx % DONUT_COLORS.length];
              const isSelected = activeReason === item.reason;
              const dimmed = Boolean(activeReason) && !isSelected;
              return (
                <circle
                  key={item.reason}
                  cx="70"
                  cy="70"
                  r={radius}
                  fill="none"
                  stroke={color}
                  strokeWidth={isSelected ? 19 : 16}
                  strokeDasharray={`${segLen} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="round"
                  transform="rotate(-90 70 70)"
                  onClick={() => onSelectReason(isSelected ? '' : item.reason)}
                  className="cursor-pointer motion-safe:transition-all motion-safe:duration-300"
                  opacity={dimmed ? 0.28 : 1}
                >
                  <title>{`${reasonLabels[item.reason] || item.reason}: ${item.count} (${item.pct}%)`}</title>
                </circle>
              );
            })}
            <text x="70" y="66" textAnchor="middle" className="fill-slate-900 text-[22px] font-semibold tabular-nums">
              {activeItem ? activeItem.count : total}
            </text>
            <text x="70" y="83" textAnchor="middle" className="fill-slate-500 text-[10px] font-medium">
              {activeItem ? `${activeItem.pct}% share` : total === 1 ? 'case' : 'cases'}
            </text>
          </svg>

          <div className="w-full min-w-0 flex-1 space-y-1.5">
            {items.map((item, idx) => {
              const color = DONUT_COLORS[idx % DONUT_COLORS.length];
              const active = activeReason === item.reason;
              return (
                <button
                  key={item.reason}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectReason(active ? '' : item.reason)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                    active ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                    <span className={`font-medium leading-tight ${active ? 'text-white' : 'text-slate-700'}`}>
                      {reasonLabels[item.reason] || item.reason}
                    </span>
                  </span>
                  <span className={`shrink-0 tabular-nums ${active ? 'text-slate-200' : 'text-slate-500'}`}>
                    {item.count} · {item.pct}%
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
