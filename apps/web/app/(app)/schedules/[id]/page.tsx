import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AutoRefresh } from '@/components/auto-refresh';
import { listScheduleOccurrences } from '@/lib/api';
import { requireSession } from '@/lib/session';
import { ACTIVE } from '@/lib/types';
import { OccurrenceDetails } from '../occurrence';

type HistoryPageProps = PageProps<'/schedules/[id]'>;

async function ScheduleHistory({ params, searchParams }: HistoryPageProps) {
  await requireSession();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const before = typeof query.before === 'string' ? query.before : undefined;
  const result = await listScheduleOccurrences(id, before);
  if (!result.ok) {
    if (result.status === 404 || result.status === 400) notFound();
    return (
      <p role="alert" className="text-sm text-bad">
        Could not load run history.
      </p>
    );
  }

  const { schedule, occurrences, nextBefore } = result.data;
  const href = `/schedules/${schedule.id}`;
  return (
    <>
      <p className="mb-6 text-sm wrap-break-word whitespace-pre-wrap text-muted">
        {schedule.message}
      </p>
      <AutoRefresh
        active={occurrences.some(({ status }) => ACTIVE.includes(status))}
        intervalMs={10_000}
      />
      {occurrences.length ? (
        <ol className="divide-y divide-line rounded-xl border border-line">
          {occurrences.map((occurrence) => (
            <li className="p-4" key={occurrence.runId}>
              <OccurrenceDetails occurrence={occurrence} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted">{before ? 'No older runs.' : 'No runs yet.'}</p>
      )}
      {(before || nextBefore) && (
        <nav
          aria-label="Run history pages"
          className="mt-4 flex flex-wrap justify-end gap-4 text-sm"
        >
          {before && (
            <Link className="underline" href={href}>
              Newest runs
            </Link>
          )}
          {nextBefore && (
            <Link className="underline" href={{ pathname: href, query: { before: nextBefore } }}>
              Older runs
            </Link>
          )}
        </nav>
      )}
    </>
  );
}

export default function ScheduleHistoryPage(props: HistoryPageProps) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-8">
        <Link href="/schedules" className="text-sm text-muted hover:text-fg">
          ← Schedules
        </Link>
        <h1 className="mt-3 mb-2 text-2xl font-semibold">Run history</h1>
        <Suspense fallback={<p className="text-sm text-muted">Loading run history…</p>}>
          <ScheduleHistory {...props} />
        </Suspense>
      </div>
    </div>
  );
}
