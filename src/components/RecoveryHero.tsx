'use client';

import { Fragment } from 'react';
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
    iconWell: string;
    activeCard: string;
    idleCard: string;
    barColor: string;
    arrowColor: string;
    countText: string;
    subText: string;
    sublabel: string;
  }
> = {
  failed_delivery: {
    icon: PackageX,
    iconWell: 'bg-slate-100 text-slate-700 ring-slate-200',
    activeCard: 'border-slate-800 bg-slate-50 ring-2 ring-slate-800/20 shadow-sm dellos-select-pop',
    idleCard: 'border-slate-200/90 bg-white hover:border-slate-300 hover:bg-slate-50/80',
    barColor: 'bg-slate-600',
    arrowColor: '#64748b',
    countText: 'text-slate-900',
    subText: 'text-slate-500',
    sublabel: 'Ingested',
  },
  simulated_outreach: {
    icon: Send,
    iconWell: 'bg-sky-50 text-sky-700 ring-sky-200/80',
    activeCard: 'border-sky-600 bg-sky-50/70 ring-2 ring-sky-500/25 shadow-sm dellos-select-pop',
    idleCard: 'border-slate-200/90 bg-white hover:border-sky-300 hover:bg-sky-50/40',
    barColor: 'bg-sky-500',
    arrowColor: '#0284c7',
    countText: 'text-slate-900',
    subText: 'text-sky-700',
    sublabel: 'Sim msg',
  },
  customer_replied: {
    icon: MessageSquareText,
    iconWell: 'bg-amber-50 text-amber-700 ring-amber-200/80',
    activeCard: 'border-amber-500 bg-amber-50/70 ring-2 ring-amber-500/25 shadow-sm dellos-select-pop',
    idleCard: 'border-slate-200/90 bg-white hover:border-amber-300 hover:bg-amber-50/40',
    barColor: 'bg-amber-500',
    arrowColor: '#d97706',
    countText: 'text-slate-900',
    subText: 'text-amber-700',
    sublabel: 'Replied',
  },
  tms_confirmed: {
    icon: CheckCircle2,
    iconWell: 'bg-teal-50 text-teal-700 ring-teal-200/80',
    activeCard: 'border-teal-600 bg-teal-50/70 ring-2 ring-teal-500/25 shadow-sm dellos-select-pop',
    idleCard: 'border-slate-200/90 bg-white hover:border-teal-300 hover:bg-teal-50/40',
    barColor: 'bg-teal-500',
    arrowColor: '#0d9488',
    countText: 'text-teal-900',
    subText: 'text-teal-700',
    sublabel: '≠ delivered',
  },
  needs_attention: {
    icon: AlertTriangle,
    iconWell: 'bg-rose-50 text-rose-700 ring-rose-200/80',
    activeCard: 'border-rose-600 bg-rose-50 ring-2 ring-rose-500/25 shadow-sm dellos-select-pop',
    idleCard: 'border-rose-200 bg-rose-50/45 hover:border-rose-300 hover:bg-rose-50/80',
    barColor: 'bg-rose-500',
    arrowColor: '#e11d48',
    countText: 'text-rose-900',
    subText: 'text-rose-700',
    sublabel: 'Ops / dispute',
  },
};

const LINEAR_STAGES: RecoveryStageKey[] = [
  'failed_delivery',
  'simulated_outreach',
  'customer_replied',
  'tms_confirmed',
];

function FlowConnector({ active, color }: { active: boolean; color: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 28 16"
      className="hidden h-4 w-5 shrink-0 xl:block"
      fill="none"
    >
      <path
        d="M 1 8 H 21"
        stroke={active ? color : '#cbd5e1'}
        strokeWidth="1.75"
        strokeDasharray="4 4"
        strokeLinecap="round"
        className={active ? 'dellos-flow-active' : undefined}
      />
      <path
        d="M 18 4 L 23 8 L 18 12"
        stroke={active ? color : '#cbd5e1'}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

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

  const renderStageButton = (stageKey: RecoveryStageKey, isException = false) => {
    const meta = RECOVERY_STAGES.find((s) => s.key === stageKey)!;
    const theme = STAGE_THEME[stageKey];
    const Icon = theme.icon;
    const count = counts[stageKey] ?? 0;
    const active = activeStage === stageKey;
    const pct = total > 0 ? Math.round((count / total) * 100) : null;

    return (
      <button
        key={stageKey}
        type="button"
        aria-pressed={active}
        title={meta.definition}
        onClick={() => onSelectStage(active ? null : stageKey)}
        className={`group flex min-w-0 flex-1 flex-col justify-between rounded-xl border px-3 py-2.5 text-left transition motion-safe:duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
          active
            ? theme.activeCard
            : isException && count === 0
              ? 'border-dashed border-slate-200 bg-slate-50/70 hover:border-slate-300'
              : theme.idleCard
        } ${count === 0 && !active ? 'opacity-80' : ''}`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ring-1 ${
              isException && count === 0 && !active
                ? 'bg-slate-100 text-slate-500 ring-slate-200'
                : theme.iconWell
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
          {pct !== null && (
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-slate-600">
              {pct}%
            </span>
          )}
        </div>

        <div className="mt-2">
          <div className="truncate text-[11px] font-medium text-slate-600">
            {isException ? 'Needs attention' : meta.shortLabel}
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5">
            <span
              className={`text-xl font-bold leading-none tracking-tight tabular-nums ${
                total === 0 ? 'text-slate-400' : isException && count === 0 ? 'text-slate-500' : theme.countText
              }`}
            >
              {count}
            </span>
            <span
              className={`truncate text-[10px] font-medium ${
                isException && count === 0 ? 'text-slate-400' : theme.subText
              }`}
            >
              {isException && count === 0 ? 'None open' : theme.sublabel}
            </span>
          </div>
        </div>

        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full motion-safe:transition-[width] motion-safe:duration-500 ${theme.barColor}`}
            style={{ width: total > 0 && count > 0 ? `${Math.max(8, pct ?? 0)}%` : '0%' }}
          />
        </div>
      </button>
    );
  };

  return (
    <div className="dellos-card flex flex-col justify-between rounded-xl border border-slate-200/90 bg-white px-4 py-3.5 xl:col-span-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">Recovery flow</h2>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-slate-700">
            {total === 0 ? '0 cases' : `${total} case${total === 1 ? '' : 's'}`}
          </span>
          <span className="text-[11px] text-slate-500">
            Click a stage to filter · Overlapping counts · TMS confirmed ≠ delivered
          </span>
        </div>

        {activeMeta && (
          <button
            type="button"
            onClick={() => onSelectStage(null)}
            className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800 transition hover:bg-teal-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            <span>Stage: {activeMeta.shortLabel}</span>
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {loading ? (
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-[88px] animate-pulse rounded-xl bg-slate-100" />
          ))}
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-2.5 xl:flex-row xl:items-stretch">
          {/* 4-step primary recovery pipeline */}
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-4 xl:flex xl:items-center xl:gap-1.5">
            {LINEAR_STAGES.map((stageKey, idx) => {
              const prevKey = idx > 0 ? LINEAR_STAGES[idx - 1] : null;
              const isLinkActive = prevKey ? counts[prevKey] > 0 && counts[stageKey] > 0 : false;
              return (
                <Fragment key={stageKey}>
                  {idx > 0 && (
                    <FlowConnector
                      active={isLinkActive}
                      color={STAGE_THEME[stageKey].arrowColor}
                    />
                  )}
                  {renderStageButton(stageKey)}
                </Fragment>
              );
            })}
          </div>

          {/* Exception branch: Needs attention (non-linear) */}
          <div className="flex items-stretch gap-2 xl:w-[158px] xl:shrink-0 xl:border-l xl:border-dashed xl:border-slate-200 xl:pl-2.5">
            <div className="flex w-full flex-col">
              <div className="mb-1 hidden items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-rose-600 xl:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                Exception branch
              </div>
              {renderStageButton('needs_attention', true)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const DONUT_COLORS = ['#0d9488', '#0284c7', '#d97706', '#e11d48', '#64748b'];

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
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  let offsetAcc = 0;

  const activeItem = items.find((i) => i.reason === activeReason);

  return (
    <div className="dellos-card flex flex-col justify-between rounded-xl border border-slate-200/90 bg-white px-4 py-3.5 xl:col-span-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">Delivery issues</h2>
          <span className="text-[11px] text-slate-500">Click to filter</span>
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
        <div className="mt-3 flex items-center gap-4">
          <div className="h-24 w-24 shrink-0 animate-pulse rounded-full bg-slate-100" />
          <div className="flex-1 space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-4 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="mt-3 flex items-center gap-4 py-1">
          <svg viewBox="0 0 110 110" className="h-[88px] w-[88px] shrink-0" aria-hidden="true">
            <circle cx="55" cy="55" r={radius} fill="none" stroke="#e2e8f0" strokeWidth="11" strokeDasharray="4 4" />
            <text x="55" y="53" textAnchor="middle" className="fill-slate-400 text-[16px] font-semibold">0</text>
            <text x="55" y="67" textAnchor="middle" className="fill-slate-400 text-[9px]">No data</text>
          </svg>
          <p className="text-[11px] leading-relaxed text-slate-500">
            Issue breakdown appears once NDR cases are loaded from the TMS or sandbox.
          </p>
        </div>
      ) : (
        <div className="mt-2.5 flex items-center gap-3.5">
          <svg
            viewBox="0 0 110 110"
            className="h-[92px] w-[92px] shrink-0"
            role="img"
            aria-label="Delivery issue distribution donut chart"
          >
            <circle cx="55" cy="55" r={radius} fill="none" stroke="#f1f5f9" strokeWidth="13" />
            {items.map((item, idx) => {
              const frac = total > 0 ? item.count / total : 0;
              const segLen = Math.max(0, frac * circumference - (items.length > 1 ? 2.5 : 0));
              const dashOffset = -offsetAcc;
              offsetAcc += frac * circumference;
              const color = DONUT_COLORS[idx % DONUT_COLORS.length];
              const isSelected = activeReason === item.reason;
              const dimmed = Boolean(activeReason) && !isSelected;
              return (
                <circle
                  key={item.reason}
                  cx="55"
                  cy="55"
                  r={radius}
                  fill="none"
                  stroke={color}
                  strokeWidth={isSelected ? 15.5 : 13}
                  strokeDasharray={`${segLen} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="round"
                  transform="rotate(-90 55 55)"
                  onClick={() => onSelectReason(isSelected ? '' : item.reason)}
                  className="cursor-pointer motion-safe:transition-all motion-safe:duration-300"
                  opacity={dimmed ? 0.25 : 1}
                >
                  <title>{`${reasonLabels[item.reason] || item.reason}: ${item.count} (${item.pct}%)`}</title>
                </circle>
              );
            })}
            <text x="55" y="53" textAnchor="middle" className="fill-slate-900 text-[18px] font-bold tabular-nums">
              {activeItem ? activeItem.count : total}
            </text>
            <text x="55" y="67" textAnchor="middle" className="fill-slate-500 text-[9px] font-medium">
              {activeItem ? `${activeItem.pct}%` : total === 1 ? 'case' : 'cases'}
            </text>
          </svg>

          <div className="min-w-0 flex-1 space-y-0.5">
            {items.map((item, idx) => {
              const color = DONUT_COLORS[idx % DONUT_COLORS.length];
              const active = activeReason === item.reason;
              return (
                <button
                  key={item.reason}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectReason(active ? '' : item.reason)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                    active ? 'bg-[#0f1f3d] text-white' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                    <span className={`truncate font-medium ${active ? 'text-white' : 'text-slate-700'}`}>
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
