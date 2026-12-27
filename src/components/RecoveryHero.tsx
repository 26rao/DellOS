'use client';

import { Activity, ArrowDownRight, ChartPie, MapPin } from 'lucide-react';
import { RECOVERY_STAGES, type RecoveryStageKey } from '@/lib/stages';

export function RecoveryFlowHero({
  counts, total, loading, unavailable, activeStage, onSelectStage, onJump,
}: {
  counts: Record<RecoveryStageKey, number>;
  total: number;
  loading: boolean;
  unavailable: boolean;
  activeStage: RecoveryStageKey | null;
  onSelectStage: (stage: RecoveryStageKey | null, keyboard: boolean) => void;
  onJump: () => void;
}) {
  return (
    <section className="recovery-board" aria-labelledby="recovery-title" aria-busy={loading}>
      <header className="recovery-heading">
        <div className="control-card-heading">
          <span className="recovery-icon"><Activity aria-hidden="true" /></span>
          <div><h2 id="recovery-title">Recovery activity</h2><p>Case stages in this sandbox session</p></div>
        </div>
        <button type="button" className="recovery-skip" onClick={onJump}>Case queue <ArrowDownRight aria-hidden="true" /></button>
      </header>
      {loading || unavailable || total === 0 ? (
        <div className="recovery-empty" role={loading ? 'status' : undefined}>
          <Activity aria-hidden="true" />
          <p>{loading ? 'Loading recovery activity…' : unavailable ? 'Recovery activity is unavailable. Retry loading cases.' : 'Create a test case or select Explore Demo Cases to see activity in your session.'}</p>
        </div>
      ) : (
        <div className="recovery-chart">
          <div className="recovery-axis" aria-hidden="true"><span>{total}</span><span>0</span></div>
          <div className="recovery-plot" role="group" aria-label="Filter cases by recovery stage">
            {RECOVERY_STAGES.map(({ key, label, definition }) => {
              const active = activeStage === key;
              const value = counts[key];
              return (
                <button key={key} type="button" data-stage={key} aria-pressed={active}
                  aria-label={`${label}, ${value} ${value === 1 ? 'case' : 'cases'}`} title={definition}
                  onClick={(event) => onSelectStage(active ? null : key, event.detail === 0)}>
                  <span className="recovery-track" aria-hidden="true">
                    <span className="recovery-bar" data-zero={value === 0} style={{ height: `${100 * value / total}%` }}>
                      <strong>{value}</strong>
                    </span>
                  </span>
                  <span className="recovery-stage-label">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <p className="recovery-note">Stages overlap. TMS confirmation records an action. Final delivery requires separate evidence.</p>
    </section>
  );
}

const issueColors = ['#315dde', '#138280', '#7467dc', '#aa5a22', '#567390'];

export function IssueBreakdown({ items, activeReason, reasonLabels, onSelectReason }: {
  items: Array<{ reason: string; count: number; pct: number }>;
  activeReason: string;
  reasonLabels: Record<string, string>;
  onSelectReason: (reason: string) => void;
}) {
  return (
    <section className="ops-surface breakdown-card" aria-labelledby="issues-heading">
      <header className="control-card-heading">
        <span className="breakdown-icon issue-icon"><ChartPie aria-hidden="true" /></span>
        <h2 id="issues-heading">Delivery issues</h2>
      </header>
      {items.length ? <>
        <div className="issue-segments" aria-hidden="true">
          {items.map(({ reason, count }, i) => (
            <span key={reason} style={{ flexGrow: count, background: issueColors[i % issueColors.length] }}
              data-dimmed={Boolean(activeReason && activeReason !== reason)} />
          ))}
        </div>
        <div className="breakdown-options" role="group" aria-label="Filter cases by issue">
          {items.map(({ reason, count }, i) => (
            <button type="button" key={reason} aria-pressed={reason === activeReason}
              onClick={() => onSelectReason(reason === activeReason ? '' : reason)}>
              <span aria-hidden="true" className="issue-key" style={{ background: issueColors[i % issueColors.length] }} />
              {reasonLabels[reason] ?? reason} <strong>{count}</strong>
            </button>
          ))}
        </div>
      </> : <p className="breakdown-empty">Issue counts appear when cases are loaded.</p>}
    </section>
  );
}

export function CityBreakdown({ cities, activeCity, onSelectCity }: {
  cities: { key: string; label: string; active: number }[];
  activeCity: string;
  onSelectCity: (city: string) => void;
}) {
  return (
    <section className="ops-surface breakdown-card city-cases" aria-labelledby="city-heading">
      <header className="control-card-heading">
        <span className="breakdown-icon city-icon"><MapPin aria-hidden="true" /></span>
        <h2 id="city-heading">Cases by city</h2><span className="city-caption">{cities.length > 4 ? 'Top 4 active cities' : 'Active queue'}</span>
      </header>
      {cities.length ? <div className="breakdown-options city-options" role="group" aria-label="Open active cases by city">
        {cities.slice(0, 4).map(({ key, label, active }) => (
          <button type="button" key={key} aria-pressed={activeCity === key}
            onClick={() => onSelectCity(activeCity === key ? '' : key)}>
            {label} <strong>{active}</strong>
          </button>
        ))}
      </div> : <p className="breakdown-empty">No active cases with a recorded city.</p>}
    </section>
  );
}
