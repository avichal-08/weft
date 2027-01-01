import { claimDueSchedule, type Db } from '@weft/db';

const CLAIM_LIMIT = 25;
const DISPATCH_TIMEOUT_MS = 2_000;

async function dispatch(enqueue: (id: string) => Promise<void>, id: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Redis dispatch timed out')),
          DISPATCH_TIMEOUT_MS,
        );
      }),
      enqueue(id),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function tickSchedules(
  db: Db,
  now: Date,
  enqueue: (id: string) => Promise<void>,
): Promise<PromiseSettledResult<void>[]> {
  const ids: string[] = [];
  for (let i = 0; i < CLAIM_LIMIT; i++) {
    const id = await claimDueSchedule(db, now);
    if (!id) break;
    ids.push(id);
  }
  return Promise.allSettled(ids.map((id) => dispatch(enqueue, id)));
}
