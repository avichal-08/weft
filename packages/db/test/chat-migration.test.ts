import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { getSession, listRunEvents, MIGRATIONS_DIR } from '../src/index.ts';
import { runs, schema, sessions } from '../src/schema.ts';
import { testDb } from '../src/testing.ts';

it('upgrades coding sessions, runs, events, commits and publication records in place', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'weft-migrations-'));
  const client = new PGlite({ extensions: { vector } });
  try {
    const meta = join(dir, 'meta');
    await mkdir(meta);
    const journal = JSON.parse(
      await readFile(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'),
    ) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx < 9);
    await Promise.all([
      writeFile(join(meta, '_journal.json'), JSON.stringify(journal)),
      ...journal.entries.map(({ tag }) =>
        copyFile(join(MIGRATIONS_DIR, tag + '.sql'), join(dir, tag + '.sql')),
      ),
    ]);

    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: dir });
    const [session] = (
      await db.execute<{ id: string }>(sql`
      insert into sessions (title, repo_url, base_ref, branch, pushed_turn, pr_number, publish_state)
      values ('old session', 'https://github.com/a/b', 'main', 'weft/old', 1, 42, 'pushed')
      returning id
    `)
    ).rows;
    const [run] = (
      await db.execute<{ id: string }>(sql`
      insert into runs (session_id, turn, task, repo_url, mode, status, attempt, summary, diff, checks)
      values (${session!.id}, 1, 'old edit', 'https://github.com/a/b', 'code', 'succeeded', 1,
              'old reply', 'old diff', '[]')
      returning id
    `)
    ).rows;
    await db.execute(sql`
      insert into runs (session_id, turn, task, repo_url, mode, status)
      values (${session!.id}, 2, 'old question', 'https://github.com/a/b', 'ask', 'succeeded')
    `);
    await db.execute(sql`
      insert into run_events (run_id, attempt, seq, type, step, data)
      values (${run!.id}, 1, 0, 'llm', 1, '{"text":"old reply"}')
    `);
    await db.execute(sql`
      insert into commits (session_id, turn, message, sha) values (${session!.id}, 1, 'old commit', 'old-sha')
    `);

    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    expect(await getSession(db, session!.id)).toMatchObject({
      id: session!.id,
      kind: 'coding',
      repoUrl: 'https://github.com/a/b',
      baseRef: 'main',
      branch: 'weft/old',
      pushedTurn: 1,
      prNumber: 42,
      publishState: 'pushed',
      turns: [
        {
          id: run!.id,
          kind: 'coding',
          turn: 1,
          mode: 'code',
          summary: 'old reply',
          diff: 'old diff',
          checks: [],
        },
        { kind: 'coding', turn: 2, mode: 'ask' },
      ],
      commits: [{ turn: 1, message: 'old commit', sha: 'old-sha' }],
    });
    expect(await listRunEvents(db, run!.id, { attempt: 1 })).toMatchObject([
      { type: 'llm', seq: 0 },
    ]);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('enforces repository fields, session kind, chat mode and session membership on fresh schema', async () => {
  const db = await testDb();
  try {
    const [chat] = await db.insert(sessions).values({ title: 'chat', kind: 'chat' }).returning();
    await expect(db.insert(sessions).values({ title: 'missing URL' })).rejects.toThrow();
    await expect(
      db.insert(sessions).values({ title: 'invalid chat', kind: 'chat', baseRef: 'main' }),
    ).rejects.toThrow();
    await expect(
      db.execute(sql`update sessions set kind = 'coding', repo_url = 'https://github.com/a/b'`),
    ).rejects.toThrow();
    const chatRun = {
      sessionId: chat!.id,
      turn: 1,
      task: 'text',
      kind: 'chat',
      mode: null,
    } as const;
    await expect(db.insert(runs).values({ ...chatRun, mode: 'code' })).rejects.toThrow();
    await expect(db.insert(runs).values({ ...chatRun, sessionId: null })).rejects.toThrow();
    await expect(
      db
        .insert(runs)
        .values({ ...chatRun, kind: 'coding', mode: 'code', repoUrl: 'https://github.com/a/b' }),
    ).rejects.toThrow();
    await expect(db.insert(runs).values(chatRun)).resolves.toBeDefined();
  } finally {
    await db.$client.close();
  }
});
