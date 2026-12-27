'use client';

import { ArrowDownRight, ChartNoAxesColumnIncreasing } from 'lucide-react';
import { RECOVERY_STAGES, type RecoveryStageKey } from '@/lib/stages';

export function RecoveryFlowHero({
  counts, total, loading, activeStage, onSelectStage,
}: {
  counts: Record<RecoveryStageKey, number>;
  total: number;
  loading: boolean;
  activeStage: RecoveryStageKey | null;
  onSelectStage: (stage: RecoveryStageKey | null) => void;
}) {
  return (
    <section className="recovery-board" aria-labelledby="recovery-title" aria-busy={loading}>
      <div className="recovery-heading">
        <div>
          <h2 id="recovery-title"><ChartNoAxesColumnIncreasing aria-hidden="true" /> Recovery activity</h2>
          <p>Cases can appear in more than one stage. A TMS update does not establish delivery.</p>
        </div>
        <a className="recovery-skip" href="#queue-title">Case queue <ArrowDownRight aria-hidden="true" /></a>
      </div>
      {loading ? <p role="status" className="recovery-empty">Loading recovery activity…</p>
        : total === 0 ? <p className="recovery-empty">Load examples or create a test case to see recorded activity.</p>
        : (
          <>
            <div className="recovery-scale" aria-hidden="true"><span>0</span><span>{total} {total === 1 ? 'case' : 'cases'}</span></div>
            <div className="recovery-plot" role="group" aria-label="Filter cases by recovery stage">
              {RECOVERY_STAGES.map(({ key, label, definition }) => (
                <button key={key} type="button" data-stage={key} aria-pressed={activeStage === key}
                  title={definition} onClick={() => onSelectStage(activeStage === key ? null : key)}>
                  <span className="recovery-stage-label">{label}</span>
                  <span className="recovery-track" aria-hidden="true">
                    <span className="recovery-bar" style={{ width: `${100 * counts[key] / total}%` }} />
                  </span>
                  <strong>{counts[key]}</strong>
                </button>
              ))}
            </div>
          </>
        )}
    </section>
  );
}

export function IssueBreakdown({
  items, activeReason, reasonLabels, onSelectReason,
}: {
  items: Array<{ reason: string; count: number; pct: number }>;
  activeReason: string;
  reasonLabels: Record<string, string>;
  onSelectReason: (reason: string) => void;
}) {
  return (
    <details className="ops-surface issue-breakdown">
      <summary className="ops-chart-summary">Delivery issues <span>{items.length} {items.length === 1 ? 'type' : 'types'}</span></summary>
      <div className="flex flex-wrap gap-2 px-3 pb-3">
        {items.map(({ reason, count }) => (
          <button type="button" key={reason} className="queue-filter" aria-pressed={reason === activeReason}
            onClick={() => onSelectReason(reason === activeReason ? '' : reason)}>
            {reasonLabels[reason] ?? reason} <span>{count}</span>
          </button>
        ))}
      </div>
    </details>
  );
}
