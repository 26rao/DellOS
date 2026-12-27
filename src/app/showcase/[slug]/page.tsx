import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, CheckCircle2, LockKeyhole } from 'lucide-react';
import { REASON_LABELS } from '@/components/case-status';
import { formatIst } from '@/lib/display-format';
import { showcaseCases } from '@/lib/showcase';
import { showcaseTimeline, showcaseTitles, type ShowcaseResult } from '@/lib/showcase-types';

export const dynamicParams = false;

export function generateStaticParams() {
  return showcaseCases.map(({ slug }) => ({ slug }));
}

const verifiedTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

function describeResult(result: ShowcaseResult): string {
  switch (result.action) {
    case 'reattempt': return `The mock TMS recorded ${result.date}, ${result.slot} slot. Final delivery evidence is unavailable.`;
    case 'prepaid': return 'The mock TMS recorded a pending prepaid request and issued a simulated link. Payment receipt is unavailable.';
    case 'rto': return 'The mock TMS accepted the return request. Return transit and receipt evidence are unavailable.';
  }
}

export default async function ShowcaseCasePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const sample = showcaseCases.find((c) => c.slug === slug);
  if (!sample) notFound();

  return (
    <main className="mx-auto w-full max-w-5xl space-y-4 px-3 py-5 text-slate-900 sm:px-6 sm:py-8">
      <Link href="/#showcase-title" className="ops-link inline-flex items-center gap-1.5"><ArrowLeft className="size-4" aria-hidden="true" /> Delivery exceptions</Link>
      <header className="ops-surface p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-blue-800">DellOS · Shared showcase</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">{showcaseTitles[sample.slug]}</h1>
            <p className="mt-1.5 text-sm text-slate-700">{REASON_LABELS[sample.issue]} · {sample.brand} · {sample.city}</p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700">
            <LockKeyhole className="size-3.5" aria-hidden="true" /> Read-only recording
          </span>
        </div>
        <p className="mt-3 text-sm text-slate-600">This is a sanitized recording from a disposable mock TMS case. Customer chat was simulated.</p>
      </header>

      <section aria-labelledby="showcase-result" className="rounded-2xl border border-teal-200 bg-teal-50 p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="size-5 shrink-0 text-teal-700" aria-hidden="true" />
          <h2 id="showcase-result" className="font-semibold text-teal-950">Recorded mock TMS result</h2>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-teal-950">{describeResult(sample.result)}</p>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-teal-900">
          <code className="rounded bg-white px-1.5 py-0.5 font-semibold">{sample.result.status}</code>
          <span>Shipment state read back <time dateTime={sample.verifiedAt}>{verifiedTime.format(Date.parse(sample.verifiedAt))} IST</time></span>
        </p>
      </section>

      <div className="grid items-start gap-4 md:grid-cols-[1.3fr_1fr]">
        <section className="ops-surface p-4 sm:p-5" aria-labelledby="showcase-conversation">
          <h2 id="showcase-conversation" className="font-semibold">Recorded conversation</h2>
          <ol className="mt-3 space-y-2">
            {sample.conversation.map(({ role, text, at }, index) => (
              <li key={`${at}-${index}`} className={`rounded-xl border p-3 ${role === 'customer' ? 'ml-4 border-blue-200 bg-blue-50' : 'mr-4 border-slate-200 bg-slate-50'}`}>
                <p className="flex flex-wrap justify-between gap-x-2 text-xs text-slate-700">
                  <strong>{role === 'customer' ? 'Synthetic customer' : 'DellOS agent'}</strong>
                  <time dateTime={at}>{formatIst(at, true)}</time>
                </p>
                <p className="mt-1 text-sm leading-relaxed text-slate-800">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="ops-surface p-4 sm:p-5" aria-labelledby="showcase-timeline">
          <h2 id="showcase-timeline" className="font-semibold">Recorded timeline</h2>
          <ol className="mt-2 divide-y divide-slate-100">
            {sample.timeline.map(({ event, at }, index) => (
              <li key={`${at}-${index}`} className="py-2.5 text-sm text-slate-800">
                {showcaseTimeline[event]}
                <time dateTime={at} className="mt-0.5 block text-xs text-slate-600">{formatIst(at, true)}</time>
              </li>
            ))}
          </ol>
        </section>
      </div>

      <nav aria-label="More showcase examples" className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 text-sm">
        {showcaseCases.filter((c) => c.slug !== sample.slug).map((c) => (
          <Link key={c.slug} href={`/showcase/${c.slug}`} className="ops-link">{showcaseTitles[c.slug]}</Link>
        ))}
      </nav>
    </main>
  );
}
