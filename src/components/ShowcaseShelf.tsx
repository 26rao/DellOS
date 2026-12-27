import Link from 'next/link';
import { ArrowUpRight, BookOpenCheck, CalendarClock, CreditCard, RotateCcw } from 'lucide-react';
import { showcaseCases } from '@/lib/showcase';
import { showcaseTitles } from '@/lib/showcase-types';

const actionIcon = { reattempt: CalendarClock, prepaid: CreditCard, rto: RotateCcw };

export function ShowcaseShelf() {
  return (
    <section className="ops-surface showcase-shelf" aria-labelledby="showcase-title">
      <div className="control-card-heading">
        <span className="brief-icon"><BookOpenCheck aria-hidden="true" /></span>
        <div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 id="showcase-title" tabIndex={-1}>Shared showcase</h2>
            <span className="showcase-readonly">Read-only</span>
          </div>
          <p>Recorded mock TMS results from simulated chats. Create a test case to try your own private conversation.</p>
        </div>
      </div>
      <ul className="showcase-options">
        {showcaseCases.map(({ slug, brand, city }) => {
          const Icon = actionIcon[slug];
          return (
            <li key={slug}>
              <Link href={`/showcase/${slug}`} className="showcase-option">
                <Icon className="showcase-option-icon" aria-hidden="true" />
                <span><strong>{showcaseTitles[slug]}</strong><span className="showcase-option-context">{brand} · {city}</span></span>
                <ArrowUpRight className="showcase-option-arrow" aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
