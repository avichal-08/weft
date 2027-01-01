import {
  addTurn,
  appendRunEvents,
  automaticMemoryEnabled,
  claimDueSchedule,
  claimMemoryReview,
  claimRun,
  completeRun,
  createSchedule,
  createSession,
  deleteMemory,
  finishMemoryReview,
  listMemories,
  recallMemories,
  saveMemory,
  setAutomaticMemory,
} from '@weft/db';
import { reset, testDb, type TestDb } from '@weft/db/testing';
import { createMockProvider, type CompletionRequest, type ContentBlock } from '@weft/llm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { reviewMemory } from '../src/automatic-memory.ts';

let db: TestDb;
beforeAll(async () => {
  db = await testDb();
});
beforeEach(async () => {
  await reset(db);
});
afterAll(async () => {
  await db.$client.close();
});

function output(candidates: unknown): { content: ContentBlock[] } {
  return { content: [{ type: 'text', text: JSON.stringify(candidates) }] };
}

const authored = (message: string) => createSession(db, { kind: 'chat', message });
const semantic = (sourceId: string, text: string, evidence: string) => ({
  sourceId,
  kind: 'semantic',
  text,
  evidence,
});

function sourceText(request: CompletionRequest) {
  const block = request.messages[0]?.content[0];
  if (block?.type !== 'text') throw new Error('missing source turns');
  return JSON.parse(block.text) as { id: string; text: string }[];
}

it('reviews only eligible user turns and deduplicates before embedding while retaining manual recall', async () => {
  expect(await automaticMemoryEnabled(db)).toBe(false);
  const old = await authored('I prefer old films.');
  const empty = createMockProvider([output([])]);
  await reviewMemory(db, () => empty);
  expect(empty.calls).toHaveLength(0);

  const manual = await saveMemory(db, { kind: 'semantic', text: 'I prefer tea.' });
  expect(manual.source).toBeNull();
  await setAutomaticMemory(db, true);

  const { session, run } = await authored('I prefer Firefox for development.');
  const attempt = await claimRun(db, run.id, 'chat-worker');
  await appendRunEvents(db, run.id, attempt!, [
    { seq: 0, step: 1, type: 'tool', data: { output: 'tool-only content' } },
  ]);
  await completeRun(db, run.id, attempt!, {
    status: 'succeeded',
    summary: 'assistant-only content',
  });
  const turn = await addTurn(db, session.id, 'We chose Dublin for the annual meetup.');
  if (!turn.ok) throw new Error('failed to add the chat turn');
  const oneOff = await authored('Summarize this paragraph once.');
  const secret = await authored('My password is fixture-password-123');
  const code = await createSession(db, {
    repoUrl: 'https://github.com/a/b',
    message: 'I prefer private coding context.',
  });
  const ask = await createSession(db, {
    repoUrl: 'https://github.com/a/b',
    message: 'I prefer private Ask context.',
    mode: 'ask',
  });
  const now = new Date();
  await createSchedule(db, {
    message: 'I prefer scheduled prompts.',
    cadence: 'once',
    firstRunAt: now,
  });
  const scheduled = await claimDueSchedule(db, now);
  expect(scheduled).toBeDefined();

  const mock = createMockProvider([
    output([
      semantic(run.id, 'I prefer Firefox.', 'I prefer Firefox'),
      semantic(run.id, '  i prefer   firefox. ', 'I prefer Firefox'),
      semantic(run.id, 'i prefer  tea.', 'I prefer Firefox'),
      {
        sourceId: turn.run.id,
        kind: 'episodic',
        text: 'The annual meetup will be in Dublin.',
        evidence: 'chose Dublin for the annual meetup',
      },
      semantic(old.run.id, 'I prefer old films.', 'prefer old films'),
      semantic(run.id, 'An unsupported memory.', 'text absent from this turn'),
      semantic(run.id, 'The password is raw-provider-fixture', 'I prefer Firefox'),
    ]),
  ]);
  const embed = vi
    .fn<(text: string, signal?: AbortSignal) => Promise<number[]>>()
    .mockResolvedValueOnce([1, 0])
    .mockRejectedValueOnce(new Error('fixture outage'));
  await reviewMemory(db, () => mock, { model: 'fixture', dimensions: 2, embed });
  expect(mock.calls).toHaveLength(1);
  const request = mock.calls[0]!;
  expect(request.tools).toBeUndefined();
  expect(request.messages).toHaveLength(1);
  const sources = sourceText(request);
  expect(new Set(sources.map(({ id }) => id))).toEqual(
    new Set([run.id, turn.run.id, oneOff.run.id]),
  );
  const input = JSON.stringify(sources);
  for (const excluded of [
    secret.run.id,
    code.run.id,
    ask.run.id,
    scheduled!,
    'assistant-only content',
    'tool-only content',
  ]) {
    expect(input).not.toContain(excluded);
  }
  expect(embed.mock.calls.map((args) => args[0])).toEqual([
    'I prefer Firefox.',
    'The annual meetup will be in Dublin.',
  ]);

  const notes = await listMemories(db);
  expect(notes).toHaveLength(3);
  expect(notes.find((note) => note.text === 'I prefer Firefox.')).toMatchObject({
    kind: 'semantic',
    embeddingStatus: 'embedded',
    source: { sessionId: session.id, turn: 1, runId: run.id },
  });
  expect(notes.find((note) => note.kind === 'episodic')).toMatchObject({
    embeddingStatus: 'text_only',
    source: { sessionId: session.id, turn: 2, runId: turn.run.id },
  });
  expect(await recallMemories(db, 'Dublin')).toMatchObject([{ kind: 'episodic' }]);
  expect(await recallMemories(db, 'tea')).toMatchObject([{ id: manual.id }]);
  await db.$client.query('delete from sessions where id = $1', [session.id]);
  expect(await listMemories(db)).toEqual([manual]);
});

it('retries a failed batch, fences an overlapping worker, and does not restore a deleted note', async () => {
  await setAutomaticMemory(db, true);
  const { run } = await authored('I prefer ceramic mugs.');
  const failed = createMockProvider(() => new Error('private provider failure'));
  await expect(reviewMemory(db, () => failed)).rejects.toThrow(
    'automatic memory batch could not be reviewed',
  );
  expect(await listMemories(db)).toEqual([]);

  const retry = createMockProvider([
    output([semantic(run.id, 'I prefer ceramic mugs.', run.task)]),
  ]);
  const overlap = createMockProvider([output([])]);
  const inFlight = reviewMemory(db, () => ({
    ...retry,
    async complete(request) {
      await reviewMemory(db, () => overlap);
      return retry.complete(request);
    },
  }));
  await inFlight;
  expect(retry.calls).toHaveLength(1);
  expect(overlap.calls).toHaveLength(0);
  const [note] = await listMemories(db);
  expect(note).toMatchObject({ text: run.task, source: { runId: run.id } });
  await deleteMemory(db, note!.id);
  await reviewMemory(db, () => retry);
  expect(retry.calls).toHaveLength(1);
  expect(await recallMemories(db, 'ceramic')).toEqual([]);
});

it('drops pending work and fences a batch when disabled before it commits, retaining saved notes', async () => {
  const kept = await saveMemory(db, { kind: 'semantic', text: 'My favorite color is blue.' });
  await setAutomaticMemory(db, true);
  const prior = await authored('I prefer mountain trails.');
  await reviewMemory(db, () =>
    createMockProvider([output([semantic(prior.run.id, prior.run.task, prior.run.task)])]),
  );

  const { run } = await authored('I prefer forest trails.');
  const mock = createMockProvider([output([semantic(run.id, run.task, run.task)])]);
  await reviewMemory(db, () => ({
    ...mock,
    async complete(request) {
      await setAutomaticMemory(db, false);
      await authored('I prefer coastal trails.');
      await setAutomaticMemory(db, true);
      return mock.complete(request);
    },
  }));
  await reviewMemory(db, () => mock);
  expect(mock.calls).toHaveLength(1);
  expect((await listMemories(db)).map(({ text }) => text).sort()).toEqual(
    [prior.run.task, kept.text].sort(),
  );
});

it('rolls back consumed sources with failed inserts and processes the remaining turns in bounded batches', async () => {
  await setAutomaticMemory(db, true);
  for (let i = 0; i < 7; i++) await authored(`Durable turn ${i}`);
  const batch = await claimMemoryReview(db);
  expect(batch?.turns).toHaveLength(6);
  const first = batch!.turns[0]!;
  await expect(
    finishMemoryReview(db, batch!, [
      {
        sourceRunId: first.id,
        kind: 'semantic',
        text: 'x'.repeat(301),
        embedding: undefined,
      },
    ]),
  ).rejects.toThrow();
  await finishMemoryReview(db, batch!, [
    {
      sourceRunId: first.id,
      kind: 'semantic',
      text: first.text,
      embedding: undefined,
    },
  ]);
  const [saved] = await listMemories(db);
  expect(saved?.source?.runId).toBe(first.id);
  const mock = createMockProvider([output([])]);
  await reviewMemory(db, () => mock);
  await reviewMemory(db, () => mock);
  expect(mock.calls).toHaveLength(1);
  expect(sourceText(mock.calls[0]!)).toHaveLength(1);
});
