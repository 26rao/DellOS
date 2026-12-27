import { ArrowDownRight, ArrowUpRight, ClipboardList, Hourglass, ShieldAlert } from 'lucide-react';
import type { summarizeOperations } from '@/lib/case-evidence';
import { requestEvidence } from '@/lib/case-evidence';
import type { ConversationCase } from '@/lib/types';
import { STATUS_META } from './case-status';
import { nextCaseStep } from './exception-queue';

type CaseRow = Omit<ConversationCase, 'customer_phone_raw' | 'eval_tms_api_key_ref'>;

export function OperationsBrief({ summary, loading, unavailable, onOpen, onReview }: {
  summary: ReturnType<typeof summarizeOperations<CaseRow>>;
  loading: boolean;
  unavailable: boolean;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
  onReview: () => void;
}) {
  const { attention, confirmations } = summary;
  const highlights = [
    ...attention.slice(0, confirmations.length ? 1 : 2),
    ...confirmations.slice(0, attention.length ? 1 : 2),
  ];

  return (
    <section className="ops-surface operations-brief" aria-labelledby="operations-brief-title" aria-busy={loading}>
      <header className="control-card-heading">
        <span className="brief-icon"><ClipboardList aria-hidden="true" /></span>
        <div><h2 id="operations-brief-title">Operations brief</h2><p>Priority work in this session</p></div>
      </header>
      {loading ? <div className="brief-placeholder" role="status">Loading priority work…</div>
        : unavailable ? <div className="brief-placeholder">Priority work is unavailable. Retry loading cases.</div>
        : <>
          <div className="brief-counts">
            <div data-tone="attention"><ShieldAlert aria-hidden="true" /><strong>{attention.length}</strong><span>Needs attention</span></div>
            <div data-tone="pending"><Hourglass aria-hidden="true" /><strong>{confirmations.length}</strong><span>Awaiting confirmation</span></div>
          </div>
          {highlights.length ? (
            <ul className="brief-cases" aria-label="Priority cases">
              {highlights.map((c) => {
                const pending = confirmations.includes(c);
                const status = c.human_takeover ? 'Human takeover' : STATUS_META[c.status].label;
                return (
                  <li key={c.conversation_id}>
                    <button type="button" onClick={(event) => onOpen(c.conversation_id, event.currentTarget)}>
                      <span className="min-w-0">
                        <span className="brief-case-title"><strong>{c.awb}</strong><span data-pending={pending}>{status}</span></span>
                        <span className="brief-case-step">{pending ? requestEvidence(c) : nextCaseStep(c)}</span>
                      </span>
                      <ArrowUpRight aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="brief-placeholder">No cases are flagged for review or waiting for action confirmation.</p>}
          <button type="button" className="brief-queue-link" onClick={onReview}>
            {attention.length ? 'Review attention queue' : 'Open case queue'} <ArrowDownRight aria-hidden="true" />
          </button>
        </>}
    </section>
  );
}
