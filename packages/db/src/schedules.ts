import { and, asc, desc, eq, getTableColumns, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { runs, scheduleOccurrences, schedules } from './schema.ts';
import { insertSessionWithRun } from './sessions.ts';
import type { Db } from './types.ts';

type Schedule = typeof schedules.$inferSelect;
const DAY_MS = 86_400_000;

export async function createSchedule(
  db: Db,
  input: Pick<Schedule, 'message' | 'cadence' | 'firstRunAt'>,
): Promise<Schedule> {
  const [schedule] = await db
    .insert(schedules)
    .values({ ...input, nextRunAt: input.firstRunAt })
    .returning();
  return schedule!;
}

export async function pauseSchedule(db: Db, id: string): Promise<Schedule | undefined> {
  const [schedule] = await db
    .update(schedules)
    .set({ pausedAt: sql`coalesce(${schedules.pausedAt}, now())`, nextRunAt: null })
    .where(eq(schedules.id, id))
    .returning();
  return schedule;
}

const occurrenceRun = {
  intendedAt: scheduleOccurrences.intendedAt,
  runId: runs.id,
  sessionId: runs.sessionId,
  status: runs.status,
};

export function listSchedules(db: Db) {
  const latest = db
    .select(occurrenceRun)
    .from(scheduleOccurrences)
    .innerJoin(runs, eq(runs.id, scheduleOccurrences.runId))
    .where(eq(scheduleOccurrences.scheduleId, schedules.id))
    .orderBy(desc(scheduleOccurrences.intendedAt))
    .limit(1)
    .as('latest');

  return db
    .select({
      ...getTableColumns(schedules),
      latest: {
        intendedAt: latest.intendedAt,
        runId: latest.runId,
        sessionId: latest.sessionId,
        status: latest.status,
      },
    })
    .from(schedules)
    .leftJoinLateral(latest, sql`true`)
    .orderBy(desc(schedules.createdAt), desc(schedules.id));
}

export async function listScheduleOccurrences(
  db: Db,
  id: string,
  { before, limit }: { before: Date | undefined; limit: number },
) {
  const [schedule] = await db
    .select({ id: schedules.id, message: schedules.message })
    .from(schedules)
    .where(eq(schedules.id, id));
  if (!schedule) return undefined;

  const rows = await db
    .select(occurrenceRun)
    .from(scheduleOccurrences)
    .innerJoin(runs, eq(runs.id, scheduleOccurrences.runId))
    .where(
      and(
        eq(scheduleOccurrences.scheduleId, id),
        before && lt(scheduleOccurrences.intendedAt, before),
      ),
    )
    .orderBy(desc(scheduleOccurrences.intendedAt))
    .limit(limit + 1);
  const occurrences = rows.slice(0, limit);
  const nextBefore = rows.length > limit ? occurrences.at(-1)!.intendedAt : null;
  return { schedule, occurrences, nextBefore };
}

export async function claimDueSchedule(db: Db, now: Date): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const [schedule] = await tx
      .select()
      .from(schedules)
      .where(and(isNull(schedules.pausedAt), lte(schedules.nextRunAt, now)))
      .orderBy(asc(schedules.nextRunAt), asc(schedules.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!schedule?.nextRunAt) return undefined;

    const next = schedule.nextRunAt.getTime();
    const daily = schedule.cadence === 'daily';
    const intendedAt = daily
      ? new Date(next + Math.floor((now.getTime() - next) / DAY_MS) * DAY_MS)
      : schedule.nextRunAt;
    const { run } = await insertSessionWithRun(tx, { kind: 'chat', message: schedule.message });
    await tx.insert(scheduleOccurrences).values({
      scheduleId: schedule.id,
      intendedAt,
      runId: run.id,
    });
    await tx
      .update(schedules)
      .set({ nextRunAt: daily ? new Date(intendedAt.getTime() + DAY_MS) : null })
      .where(eq(schedules.id, schedule.id));
    return run.id;
  });
}

export async function listActiveScheduledRunIds(db: Db): Promise<string[]> {
  const rows = await db
    .select({ id: runs.id })
    .from(runs)
    .innerJoin(scheduleOccurrences, eq(scheduleOccurrences.runId, runs.id))
    .where(inArray(runs.status, ['queued', 'running']))
    .orderBy(asc(runs.createdAt), asc(runs.id));
  return rows.map(({ id }) => id);
}
