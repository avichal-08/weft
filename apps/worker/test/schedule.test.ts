import {
  cancelRun,
  claimRun,
  completeRun,
  createSchedule,
  getRun,
  getSession,
  listSchedules,
  pauseSchedule,
} from '@weft/db';
import { reset, testDb, type TestDb } from '@weft/db/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcileRuns } from '../src/reconcile.ts';
import { tickSchedules } from '../src/schedule.ts';

let db: TestDb;
beforeAll(async () => {
  db = await testDb();
});
beforeEach(async () => {
  await reset(db);
});

const date = (value: string) => new Date(value);
const firstRunAt = date('2026-05-01T09:30:00Z');
const schedule = (cadence: 'once' | 'daily' = 'once') =>
  createSchedule(db, {
    cadence,
    firstRunAt,
    message: 'Summarize the latest news and search the web',
  });
const enqueue = () => vi.fn((_id: string) => Promise.resolve());

describe('scheduled runs', () => {
  it('dispatches an overdue one-time task once, in a fresh repo-free chat', async () => {
    const { id, message } = await schedule();
    const send = enqueue();
    await tickSchedules(db, date('2026-05-01T09:29:59Z'), send);
    expect(send).not.toHaveBeenCalled();
    expect(await listSchedules(db)).toMatchObject([{ id, latest: null, nextRunAt: firstRunAt }]);

    await tickSchedules(db, date('2026-05-03T09:35:00Z'), send);
    await tickSchedules(db, date('2026-05-04T09:30:00Z'), send);
    expect(send).toHaveBeenCalledTimes(1);
    const runId = send.mock.calls[0]![0];
    const run = (await getRun(db, runId))!;
    expect(run).toMatchObject({ kind: 'chat', task: message, status: 'queued', mode: null });
    expect(await getSession(db, run.sessionId!)).toMatchObject({
      kind: 'chat',
      repoUrl: null,
      turns: [{ id: runId, turn: 1, kind: 'chat', repoUrl: null }],
    });
    expect(await listSchedules(db)).toMatchObject([
      {
        id,
        nextRunAt: null,
        latest: { intendedAt: firstRunAt, runId, status: 'queued', sessionId: run.sessionId },
      },
    ]);
  });

  it('runs only the latest missed daily occurrence and resumes the UTC cadence in a new chat', async () => {
    await schedule('daily');
    const send = enqueue();
    const caughtUp = date('2026-05-04T09:30:00Z');
    const next = date('2026-05-05T09:30:00Z');
    await tickSchedules(db, date('2026-05-05T09:29:59Z'), send);
    await tickSchedules(db, date('2026-05-05T09:29:59Z'), send);
    expect(send).toHaveBeenCalledTimes(1);
    const latest = (await listSchedules(db))[0]!.latest;
    expect(latest?.intendedAt).toEqual(caughtUp);
    expect(await listSchedules(db)).toMatchObject([{ nextRunAt: next }]);

    await tickSchedules(db, next, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await listSchedules(db)).toMatchObject([
      {
        latest: { intendedAt: next, runId: send.mock.calls[1]![0] },
        nextRunAt: date('2026-05-06T09:30:00Z'),
      },
    ]);
    expect((await listSchedules(db))[0]!.latest?.sessionId).not.toBe(latest?.sessionId);
  });

  it('pauses future occurrences while the existing run can still be stopped', async () => {
    const { id } = await schedule('daily');
    const beforeFirst = await schedule();
    await pauseSchedule(db, beforeFirst.id);
    const send = enqueue();
    await tickSchedules(db, firstRunAt, send);
    const runId = send.mock.calls[0]![0];
    const paused = await pauseSchedule(db, id);
    expect((await pauseSchedule(db, id))?.pausedAt).toEqual(paused?.pausedAt);
    await tickSchedules(db, date('2026-05-05T09:30:00Z'), send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await getRun(db, runId)).toMatchObject({ status: 'queued' });
    expect(await cancelRun(db, runId)).toBe(true);
    expect((await listSchedules(db)).find((row) => row.id === id)).toMatchObject({
      nextRunAt: null,
      latest: { runId, status: 'cancelled' },
    });
  });

  it('creates only one occurrence across overlapping ticks', async () => {
    await schedule('daily');
    const send = enqueue();
    await Promise.all([tickSchedules(db, firstRunAt, send), tickSchedules(db, firstRunAt, send)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await listSchedules(db)).toMatchObject([
      { latest: { intendedAt: firstRunAt, runId: send.mock.calls[0]![0] } },
    ]);
  });

  it('recovers the committed run using the same ID after enqueue fails', async () => {
    await schedule();
    const failed = vi.fn(async (id: string) => {
      expect(await getRun(db, id)).toMatchObject({ status: 'queued' });
      throw new Error('redis offline');
    });
    expect(await tickSchedules(db, firstRunAt, failed)).toEqual([
      { status: 'rejected', reason: new Error('redis offline') },
    ]);
    const runId = failed.mock.calls[0]![0];
    const send = enqueue();
    const missing = { getJob: () => Promise.resolve(undefined) };
    expect(await reconcileRuns(db, missing, send, true)).toEqual([runId]);
    expect(send).toHaveBeenCalledExactlyOnceWith(runId);

    const oldAttempt = (await claimRun(db, runId, 'old'))!;
    const currentAttempt = (await claimRun(db, runId, 'new'))!;
    expect(await completeRun(db, runId, oldAttempt, { status: 'succeeded', summary: 'old' })).toBe(
      false,
    );
    expect(
      await completeRun(db, runId, currentAttempt, { status: 'succeeded', summary: 'result' }),
    ).toBe(true);
    expect(await reconcileRuns(db, missing, send, true)).toEqual([]);
    expect(await getRun(db, runId)).toMatchObject({ status: 'succeeded', summary: 'result' });
  });

  it('releases the tick when dispatch never settles', async () => {
    await schedule();
    let signalDispatch!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      signalDispatch = resolve;
    });
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const tick = tickSchedules(db, firstRunAt, () => {
        signalDispatch();
        return new Promise<void>(() => {});
      });
      await dispatchStarted;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await tick).toEqual([
        { status: 'rejected', reason: new Error('Redis dispatch timed out') },
      ]);
    } finally {
      vi.useRealTimers();
    }
    expect(await tickSchedules(db, firstRunAt, enqueue())).toEqual([]);
    expect(await listSchedules(db)).toMatchObject([{ latest: { status: 'queued' } }]);
  });
});
