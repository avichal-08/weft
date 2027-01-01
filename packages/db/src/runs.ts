import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { runEvents, runs } from './schema.ts';
import type {
  CompleteRunInput,
  CreateRunInput,
  Db,
  ListRunsOptions,
  NewRunEvent,
  Run,
  RunUsage,
} from './types.ts';

const ACTIVE = ['queued', 'running'] as const;

export async function createRun(db: Db, input: CreateRunInput): Promise<Run> {
  const [run] = await db
    .insert(runs)
    .values({ ...input, kind: 'coding' })
    .returning();
  return run!;
}

export async function getRun(db: Db, id: string): Promise<Run | undefined> {
  const [run] = await db.select().from(runs).where(eq(runs.id, id));
  return run;
}

export async function listChatHistory(db: Db, sessionId: string, turn: number, limit: number) {
  const prior = await db
    .select({ task: runs.task, summary: runs.summary })
    .from(runs)
    .where(and(eq(runs.sessionId, sessionId), lt(runs.turn, turn), eq(runs.status, 'succeeded')))
    .orderBy(desc(runs.turn))
    .limit(limit);
  return prior.reverse();
}

export async function listRuns(db: Db, opts: ListRunsOptions = {}): Promise<Run[]> {
  return db
    .select()
    .from(runs)
    .where(opts.status ? eq(runs.status, opts.status) : undefined)
    .orderBy(desc(runs.createdAt))
    .limit(Math.min(opts.limit ?? 50, 200));
}

export async function claimRun(db: Db, id: string, workerId: string): Promise<number | undefined> {
  const [row] = await db
    .update(runs)
    .set({
      status: 'running',
      attempt: sql`${runs.attempt} + 1`,
      workerId,
      startedAt: sql`now()`,
    })
    .where(and(eq(runs.id, id), inArray(runs.status, ACTIVE)))
    .returning({ attempt: runs.attempt });
  return row?.attempt;
}

const fenced = (id: string, attempt: number) =>
  and(eq(runs.id, id), eq(runs.attempt, attempt), eq(runs.status, 'running'));

export async function recordProgress(
  db: Db,
  id: string,
  attempt: number,
  usage: RunUsage,
): Promise<boolean> {
  const rows = await db
    .update(runs)
    .set(usage)
    .where(fenced(id, attempt))
    .returning({ id: runs.id });
  return rows.length === 1;
}

export async function completeRun(
  db: Db,
  id: string,
  attempt: number,
  input: CompleteRunInput,
  finalEvent?: NewRunEvent,
): Promise<boolean> {
  const update = async (connection: Db) => {
    const rows = await connection
      .update(runs)
      .set({ ...input, finishedAt: sql`now()` })
      .where(fenced(id, attempt))
      .returning({ id: runs.id });
    return rows.length === 1;
  };
  if (!finalEvent) return update(db);
  return db.transaction(async (tx) => {
    if (!(await update(tx))) return false;
    await tx.insert(runEvents).values({ ...finalEvent, runId: id, attempt });
    return true;
  });
}

export async function cancelRun(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .update(runs)
    .set({ status: 'cancelled', finishedAt: sql`now()` })
    .where(and(eq(runs.id, id), inArray(runs.status, ACTIVE)))
    .returning({ id: runs.id });
  return rows.length === 1;
}
