import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { memories, runs } from './schema.ts';
import type { Db } from './types.ts';

const note = {
  id: memories.id,
  kind: memories.kind,
  text: memories.text,
  createdAt: memories.createdAt,
};

type EmbeddingStatus = 'embedded' | 'text_only';

const savedNote = {
  ...note,
  embeddingStatus: sql<EmbeddingStatus>`case when ${memories.embedding} is null then 'text_only' else 'embedded' end`,
};

export type Memory = Pick<typeof memories.$inferSelect, keyof typeof note> & {
  embeddingStatus: EmbeddingStatus;
  source: { runId: string; sessionId: string | null; turn: number | null } | null;
};
type EmbeddingSpace = { model: string; dimensions: number };
export type MemoryEmbedding = { model: string; vector: number[] };
type MemoryInput = Pick<Memory, 'kind' | 'text'>;

export const memoryValues = (input: MemoryInput, embedding?: MemoryEmbedding) => ({
  kind: input.kind,
  text: input.text,
  embeddingModel: embedding?.model ?? null,
  embedding: embedding?.vector ?? null,
});

export async function saveMemory(
  db: Db,
  input: MemoryInput,
  embedding?: MemoryEmbedding,
): Promise<Memory> {
  const [saved] = await db
    .insert(memories)
    .values(memoryValues(input, embedding))
    .returning(savedNote);
  return { ...saved!, source: null };
}

export function listMemories(db: Db): Promise<Memory[]> {
  return db
    .select({
      ...savedNote,
      source: { runId: runs.id, sessionId: runs.sessionId, turn: runs.turn },
    })
    .from(memories)
    .leftJoin(runs, eq(memories.sourceRunId, runs.id))
    .orderBy(desc(memories.createdAt), desc(memories.id));
}

export async function uniqueMemoryCandidates<T extends { text: string }>(
  db: Db,
  candidates: T[],
): Promise<T[]> {
  const unique = new Map<string, T>();
  for (const candidate of candidates) {
    const key = candidate.text.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!unique.has(key)) unique.set(key, candidate);
  }
  if (!unique.size) return [];
  const key = sql<string>`lower(btrim(regexp_replace(${memories.text}, '[[:space:]]+', ' ', 'g')))`;
  const existing = await db
    .select({ key })
    .from(memories)
    .where(inArray(key, [...unique.keys()]));
  for (const row of existing) unique.delete(row.key);
  return [...unique.values()];
}

export async function deleteMemory(db: Db, id: string): Promise<boolean> {
  const removed = await db
    .delete(memories)
    .where(eq(memories.id, id))
    .returning({ id: memories.id });
  return removed.length !== 0;
}

function compatible({ model, dimensions }: EmbeddingSpace) {
  return and(
    eq(memories.embeddingModel, model),
    sql`vector_dims(${memories.embedding}) = ${dimensions}`,
  );
}

export async function hasMemoryVectors(db: Db, space: EmbeddingSpace): Promise<boolean> {
  const [row] = await db
    .select({ id: memories.id })
    .from(memories)
    .where(compatible(space))
    .limit(1);
  return Boolean(row);
}

export function recallMemories(db: Db, message: string, embedding?: MemoryEmbedding) {
  // Match any shared stemmed term so questions can include words absent from a short note.
  const query = sql`(
    select to_tsquery('simple', string_agg(quote_literal(term), ' | '))
    from unnest(tsvector_to_array(to_tsvector('english', ${message}))) as words(term)
  )`;
  const document = sql`to_tsvector('english', ${memories.text})`;
  // Evaluate the distance only for compatible rows. Cosine similarity below 0.5
  // contributes nothing, so unrelated notes do not fill the available slots.
  const semantic = embedding
    ? sql`case when ${compatible({ model: embedding.model, dimensions: embedding.vector.length })}
      then 1 - (${memories.embedding} <=> ${JSON.stringify(embedding.vector)}::vector) - 0.5
      else 0 end`
    : sql`0`;
  const ranked = db.$with('ranked_memories').as(
    db
      .select({
        ...note,
        score:
          sql<number>`greatest(0, ${semantic}) + coalesce(ts_rank(${document}, ${query}), 0)`.as(
            'score',
          ),
      })
      .from(memories),
  );
  return db
    .with(ranked)
    .select({
      id: ranked.id,
      kind: ranked.kind,
      text: ranked.text,
      createdAt: ranked.createdAt,
    })
    .from(ranked)
    .where(gt(ranked.score, 0))
    .orderBy(desc(ranked.score), desc(ranked.createdAt), desc(ranked.id))
    .limit(8);
}
