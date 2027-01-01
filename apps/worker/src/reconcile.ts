import { listActiveScheduledRunIds, listRuns, type Db } from '@weft/db';

type Job = { getState(): Promise<string>; remove(): Promise<void> };
export type JobLookup = { getJob(id: string): Promise<Job | undefined | null> };

const LIVE_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']);
const PAGE = 200;

export async function reconcileRuns(
  db: Db,
  queue: JobLookup,
  enqueue: (runId: string) => Promise<void>,
  scheduledOnly = false,
): Promise<string[]> {
  const active = new Set(await listActiveScheduledRunIds(db));
  if (!scheduledOnly) {
    for (const status of ['queued', 'running'] as const) {
      for (const run of await listRuns(db, { status, limit: PAGE })) active.add(run.id);
    }
  }
  const requeued: string[] = [];
  for (const id of active) {
    const job = await queue.getJob(id);
    if (job && LIVE_STATES.has(await job.getState())) continue;
    await job?.remove();
    await enqueue(id);
    requeued.push(id);
  }
  return requeued;
}
