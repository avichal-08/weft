import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  memoryValues,
  uniqueMemoryCandidates,
  type Memory,
  type MemoryEmbedding,
} from './memories.ts';
import { memories, memoryReviewQueue, memorySettings, runs } from './schema.ts';
import type { Db, Run } from './types.ts';

const batchSize = 6;
const settingRow = eq(memorySettings.id, 1);
const clearLease = { leaseToken: null, leaseUntil: null };

export async function automaticMemoryEnabled(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ enabled: memorySettings.enabled })
    .from(memorySettings)
    .where(settingRow);
  return row!.enabled;
}

export async function setAutomaticMemory(db: Db, enabled: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    if (enabled) {
      await tx.update(memorySettings).set({ enabled }).where(settingRow);
      return;
    }
    await tx
      .update(memorySettings)
      .set({ enabled, ...clearLease })
      .where(settingRow);
    await tx.delete(memoryReviewQueue);
  });
}

export async function queueMemoryReview(db: Db, run: Run): Promise<void> {
  if (run.kind !== 'chat' || run.repoUrl !== null || !run.sessionId) return;
  // serialize eligibility with changes to the operator setting
  const [setting] = await db
    .select({ enabled: memorySettings.enabled })
    .from(memorySettings)
    .where(settingRow)
    .for('share');
  if (setting?.enabled) await db.insert(memoryReviewQueue).values({ runId: run.id });
}

type MemoryBatch = { token: string; turns: { id: string; text: string }[] };

export async function claimMemoryReview(db: Db): Promise<MemoryBatch | undefined> {
  return db.transaction(async (tx) => {
    const [available] = await tx
      .select({ id: memorySettings.id })
      .from(memorySettings)
      .where(
        and(
          settingRow,
          eq(memorySettings.enabled, true),
          or(isNull(memorySettings.leaseUntil), lte(memorySettings.leaseUntil, sql`now()`)),
        ),
      )
      .for('update', { skipLocked: true });
    if (!available) return;
    const turns = await tx
      .select({ id: runs.id, text: runs.task })
      .from(memoryReviewQueue)
      .innerJoin(runs, eq(memoryReviewQueue.runId, runs.id))
      .orderBy(asc(memoryReviewQueue.queuedAt), asc(memoryReviewQueue.runId))
      .limit(batchSize);
    if (!turns.length) return;

    const token = randomUUID();
    await tx
      .update(memorySettings)
      .set({ leaseToken: token, leaseUntil: sql`now() + interval '2 minutes'` })
      .where(settingRow);
    return { token, turns };
  });
}

export async function releaseMemoryReview(db: Db, token: string): Promise<void> {
  await db
    .update(memorySettings)
    .set(clearLease)
    .where(and(settingRow, eq(memorySettings.leaseToken, token)));
}

type ReviewedMemory = Pick<Memory, 'kind' | 'text'> & {
  sourceRunId: string;
  embedding: MemoryEmbedding | undefined;
};

export async function finishMemoryReview(
  db: Db,
  batch: MemoryBatch,
  candidates: ReviewedMemory[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const [active] = await tx
      .select({ id: memorySettings.id })
      .from(memorySettings)
      .where(
        and(
          settingRow,
          eq(memorySettings.enabled, true),
          eq(memorySettings.leaseToken, batch.token),
          gt(memorySettings.leaseUntil, sql`now()`),
        ),
      )
      .for('update');
    if (!active) return;

    // consuming sources in the same transaction prevents retries from restoring deleted notes
    const consumed = await tx
      .delete(memoryReviewQueue)
      .where(
        inArray(
          memoryReviewQueue.runId,
          batch.turns.map(({ id }) => id),
        ),
      )
      .returning({ id: memoryReviewQueue.runId });
    const sourceIds = new Set(consumed.map(({ id }) => id));
    const unique = await uniqueMemoryCandidates(
      tx,
      candidates.filter((note) => sourceIds.has(note.sourceRunId)),
    );
    if (unique.length) {
      await tx.insert(memories).values(
        unique.map(({ sourceRunId, embedding, ...note }) => ({
          ...memoryValues(note, embedding),
          sourceRunId,
        })),
      );
    }
    await releaseMemoryReview(tx, batch.token);
  });
}
