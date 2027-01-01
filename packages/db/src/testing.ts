import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_DIR } from './migrate.ts';
import { schema } from './schema.ts';

export async function testDb() {
  const db = drizzle(new PGlite({ extensions: { vector } }), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return db;
}

export type TestDb = Awaited<ReturnType<typeof testDb>>;

export async function reset(db: TestDb) {
  await db.execute(sql`truncate table sessions, runs, memories, schedules cascade`);
  await db.execute(
    sql`update memory_settings set enabled = false, lease_token = null, lease_until = null`,
  );
}
