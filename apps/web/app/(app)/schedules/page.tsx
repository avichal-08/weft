import Link from 'next/link';
import { Suspense } from 'react';
import { AutoRefresh } from '@/components/auto-refresh';
import { listSchedules } from '@/lib/api';
import { requireSession } from '@/lib/session';
import { ACTIVE } from '@/lib/types';
import { CreateScheduleForm, PauseScheduleForm } from './forms';
import { OccurrenceDetails, UtcTime } from './occurrence';

async function ScheduleContent() {
  await requireSession();
  const result = await listSchedules();
  const schedules = result.ok ? result.data.schedules : [];

  return (
    <>
      <CreateScheduleForm />
      <AutoRefresh
        active={schedules.some(
          ({ nextRunAt, latest }) =>
            nextRunAt !== null || (latest !== null && ACTIVE.includes(latest.status)),
        )}
        intervalMs={10_000}
      />
      <section aria-labelledby="saved-schedules" className="mt-8">
        <h2 id="saved-schedules" className="mb-3 text-lg font-semibold">
          Saved schedules
        </h2>
        {!result.ok ? (
          <p role="alert" className="text-sm text-bad">
            Could not load schedules.
          </p>
        ) : schedules.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {schedules.map(({ id, message, cadence, nextRunAt, pausedAt, latest }) => (
              <li key={id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="text-sm wrap-break-word whitespace-pre-wrap">{message}</p>
                  <p className="mt-1 text-xs text-muted">
                    {cadence === 'daily' ? 'Daily' : 'Once'}
                    {' · '}
                    {pausedAt ? (
                      'Paused'
                    ) : nextRunAt ? (
                      <>
                        Next run <UtcTime value={nextRunAt} />
                      </>
                    ) : (
                      'Run created'
                    )}
                  </p>
                  {latest && (
                    <div className="mt-3">
                      <OccurrenceDetails occurrence={latest} prefix="Latest run" />
                    </div>
                  )}
                </div>
                <div className="grid justify-items-end gap-1">
                  <Link
                    href={`/schedules/${id}`}
                    className="rounded-lg px-2 py-1 text-sm text-muted hover:bg-surface-2 hover:text-fg"
                  >
                    Run history
                  </Link>
                  {nextRunAt && <PauseScheduleForm id={id} />}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No schedules yet.</p>
        )}
      </section>
    </>
  );
}

export default function SchedulesPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-8">
        <h1 className="mb-6 text-2xl font-semibold">Schedules</h1>
        <Suspense fallback={<p className="text-sm text-muted">Loading schedules…</p>}>
          <ScheduleContent />
        </Suspense>
      </div>
    </div>
  );
}
