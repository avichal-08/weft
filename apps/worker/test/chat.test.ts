import {
  addTurn,
  cancelRun,
  claimRun,
  completeRun,
  createSession,
  deleteMemory,
  saveMemory,
  getRun,
  listRunEvents,
} from '@weft/db';
import { reset, testDb, type TestDb } from '@weft/db/testing';
import {
  createMockProvider,
  LLMError,
  type CompletionRequest,
  type Embedder,
  type CompletionResponse,
  type LLMProvider,
  type MockTurn,
} from '@weft/llm';
import type { LiveMessage } from '@weft/queue';
import { createSandbox, imageId } from '@weft/sandbox';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { cloneRepo } from '../src/clone.ts';
import { executeRun } from '../src/execute.ts';

vi.mock('@weft/sandbox', { spy: true });
vi.mock('../src/clone.ts', { spy: true });

let db: TestDb;
beforeAll(async () => {
  db = await testDb();
});
beforeEach(async () => {
  await reset(db);
  vi.clearAllMocks();
});

const reply = (text: string): MockTurn => ({ content: [{ type: 'text', text }] });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function worker(
  llm: LLMProvider,
  watchIntervalMs = 5,
  onLive?: (message: LiveMessage) => void | Promise<void>,
  embedder?: Embedder,
) {
  const live: LiveMessage[] = [];
  const logs: string[] = [];
  return {
    live,
    logs,
    execute: (id: string) =>
      executeRun(
        {
          db,
          workerId: 'test',
          sandboxImage: 'unavailable',
          createLLM: () => llm,
          embedder,
          watchIntervalMs,
          retry: { sleep: () => Promise.resolve() },
          log: (line) => logs.push(line),
          live: (_id, message) => {
            live.push(message);
            return Promise.resolve(onLive?.(message));
          },
        },
        id,
      ),
  };
}

it('keeps only the newest eight completed exchanges, streams the answer, and records usage', async () => {
  const first = await createSession(db, { kind: 'chat', message: 'oldest' });
  let current = first.run;
  for (let turn = 1; turn <= 11; turn++) {
    if (turn === 10) {
      await cancelRun(db, current.id);
    } else {
      const attempt = await claimRun(db, current.id, 'history');
      await completeRun(db, current.id, attempt!, {
        status: 'succeeded',
        summary: 'reply ' + turn + (turn === 11 ? 'x'.repeat(2500) : ''),
      });
    }
    const input = turn === 11 ? 'current' : 'question ' + (turn + 1);
    const added = await addTurn(db, first.session.id, input);
    if (!added.ok) throw new Error(added.reason);
    current = added.run;
  }
  const mock = createMockProvider([
    {
      ...reply('The new answer.'),
      usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 2 },
    },
  ]);
  let replyAtPublish: Awaited<ReturnType<typeof getRun>>;
  let traceAtPublish: Awaited<ReturnType<typeof listRunEvents>> | undefined;
  const { execute, live } = worker(mock, 5, async (message) => {
    if (message.kind !== 'event') return;
    replyAtPublish = await getRun(db, current.id);
    traceAtPublish = await listRunEvents(db, current.id, { attempt: 1 });
  });
  await expect(execute(current.id)).resolves.toMatchObject({ status: 'succeeded', recorded: true });
  const request = mock.calls[0]!;
  expect(request.tools).toBeUndefined();
  expect(request.maxTokens).toBe(2048);
  expect(request.messages.map((message) => message.role)).toEqual([
    ...Array.from({ length: 8 }, () => ['user', 'assistant']).flat(),
    'user',
  ]);
  const contents = request.messages.map((message) => message.content[0]);
  expect(contents[0]).toEqual({ type: 'text', text: 'question 3' });
  expect(contents[13]).toEqual({ type: 'text', text: 'reply 9' });
  expect(contents[14]).toEqual({ type: 'text', text: 'question 11' });
  expect(contents[15]).toEqual({ type: 'text', text: 'reply 11' + 'x'.repeat(1991) + '…' });
  expect(contents[16]).toEqual({ type: 'text', text: 'current' });
  expect(live).toContainEqual({
    kind: 'text',
    attempt: 1,
    step: 1,
    offset: 0,
    text: 'The new answer.',
  });
  expect(live.map((event) => event.kind)).toEqual(['phase', 'text', 'event', 'end']);
  expect(replyAtPublish).toMatchObject({
    status: 'succeeded',
    summary: 'The new answer.',
    steps: 1,
    inputTokens: 100,
    outputTokens: 5,
    cacheReadTokens: 2,
    diff: null,
    checks: null,
  });
  expect(traceAtPublish).toMatchObject([
    { type: 'llm', step: 1, data: { text: 'The new answer.', usage: { outputTokens: 5 } } },
  ]);
  expect(cloneRepo).not.toHaveBeenCalled();
  expect(createSandbox).not.toHaveBeenCalled();
  expect(imageId).not.toHaveBeenCalled();
});

it('resets streamed text on retry before saving the replacement reply', async () => {
  const { run } = await createSession(db, { kind: 'chat', message: 'Hello' });
  const mock = createMockProvider((request, index) => {
    if (index === 1) return reply('Replacement');
    request.onText?.({ type: 'text', text: 'Discarded' });
    return new LLMError({ message: 'retryable provider error', kind: 'server', provider: 'mock' });
  });
  const { execute, live } = worker(mock);
  await execute(run.id);
  expect(live.filter((event) => event.kind === 'text')).toEqual([
    { kind: 'text', attempt: 1, offset: 0, step: 1, text: '' },
    { kind: 'text', attempt: 1, offset: 0, step: 1, text: 'Replacement' },
  ]);
  expect(await getRun(db, run.id)).toMatchObject({ status: 'succeeded', summary: 'Replacement' });
});

it.each([
  {
    response: new LLMError({ message: 'secret-value', kind: 'auth', provider: 'mock' }),
    status: 'error',
    kind: 'llm_auth',
  },
  { response: reply('  '), status: 'failed', kind: 'chat_no_reply' },
  {
    response: { ...reply('partial'), stopReason: 'max_tokens' } satisfies MockTurn,
    status: 'failed',
    kind: 'chat_output_limit',
  },
  { response: reply('x'.repeat(24_001)), status: 'failed', kind: 'chat_output_limit' },
  {
    response: {
      content: [{ type: 'tool_call', id: 'id', name: 'tool', input: 'secret-value' }],
    } satisfies MockTurn,
    status: 'error',
    kind: 'chat_tool_call',
  },
])('records $kind without saving unusable content', async ({ response, kind, status }) => {
  const { run } = await createSession(db, { kind: 'chat', message: 'Hello' });
  const { execute, logs, live } = worker(createMockProvider(() => response));
  await execute(run.id);
  const record = await getRun(db, run.id);
  expect(record).toMatchObject({ status, failureKind: kind, summary: null });
  const events = await listRunEvents(db, run.id, { attempt: 1 });
  expect(JSON.stringify({ record, events, logs, live })).not.toContain('secret-value');
});

it.each(['cancel', 'takeover'])('discards a late reply after %s', async (action) => {
  const { run } = await createSession(db, { kind: 'chat', message: 'Hello' });
  const started = deferred<CompletionRequest>();
  const late = deferred<CompletionResponse>();
  const mock = createMockProvider([reply('Late reply')]);
  const { execute, live } = worker({
    ...mock,
    complete: (request) => {
      started.resolve(request);
      return late.promise;
    },
  });
  const running = execute(run.id);
  const { signal, onText } = await started.promise;
  const aborted = new Promise<void>((resolve) => {
    signal!.addEventListener('abort', () => resolve(), { once: true });
  });
  if (action === 'cancel') await cancelRun(db, run.id);
  else expect(await claimRun(db, run.id, 'replacement')).toBe(2);
  await aborted;
  onText?.({ type: 'text', text: 'Late reply' });
  late.resolve(await mock.complete({ system: '', messages: [] }));
  await expect(running).resolves.toEqual({ kind: 'fenced' });
  expect(await getRun(db, run.id)).toMatchObject({
    status: action === 'cancel' ? 'cancelled' : 'running',
    summary: null,
  });
  expect(await listRunEvents(db, run.id, { attempt: 1 })).toEqual([]);
  expect(live.map((event) => event.kind)).toEqual(['phase']);
});

it.each(['cancel', 'takeover'])(
  'fences the reply when %s commits before the watch poll',
  async (action) => {
    const { run } = await createSession(db, { kind: 'chat', message: 'Hello' });
    const started = deferred<CompletionRequest>();
    const streamed = deferred<void>();
    const late = deferred<CompletionResponse>();
    const mock = createMockProvider([reply('Late reply')]);
    const { execute, live } = worker(
      {
        ...mock,
        complete: (request) => {
          started.resolve(request);
          return late.promise;
        },
      },
      2 ** 31 - 1,
      (message) => {
        if (message.kind === 'text') streamed.resolve();
      },
    );
    const running = execute(run.id);
    const { signal, onText } = await started.promise;
    onText?.({ type: 'text', text: 'Partial answer' });
    await streamed.promise;
    const response = await mock.complete({ system: '', messages: [] });

    if (action === 'cancel') expect(await cancelRun(db, run.id)).toBe(true);
    else expect(await claimRun(db, run.id, 'replacement')).toBe(2);
    expect(signal!.aborted).toBe(false);
    late.resolve(response);

    await expect(running).resolves.toEqual({ kind: 'fenced' });
    expect(await getRun(db, run.id)).toMatchObject({
      status: action === 'cancel' ? 'cancelled' : 'running',
      summary: null,
    });
    expect(await listRunEvents(db, run.id, { attempt: 1 })).toEqual([]);
    expect(live.map((message) => message.kind)).toEqual(['phase', 'text']);
  },
);

const memorySpace = { model: 'fixture-v1', dimensions: 2 };

it('recalls a saved fact from a paraphrase in a separate chat without recording injected notes', async () => {
  await createSession(db, { kind: 'chat', message: 'What should I pack for lunch?' });
  const text = 'My favorite lunch is falafel.';
  await saveMemory(db, { kind: 'semantic', text }, { model: memorySpace.model, vector: [1, 0] });
  await saveMemory(
    db,
    { kind: 'episodic', text: 'The bus arrived late.' },
    {
      model: memorySpace.model,
      vector: [0, 1],
    },
  );

  const task = 'Which midday meal do I enjoy most?';
  const { run } = await createSession(db, { kind: 'chat', message: task });
  const embed = vi.fn().mockResolvedValue([1, 0]);
  const mock = createMockProvider([reply('I found a preference.')]);
  await worker(mock, 5, undefined, { ...memorySpace, embed }).execute(run.id);

  expect(embed).toHaveBeenCalledExactlyOnceWith(task, expect.any(AbortSignal));
  expect(mock.calls[0]!.system).not.toContain(text);
  const [current] = mock.calls[0]!.messages;
  expect(mock.calls[0]!.messages).toHaveLength(1);
  expect(current?.role).toBe('user');
  expect(current?.content).toHaveLength(2);
  const [context, input] = current!.content;
  if (context?.type !== 'text') throw new Error('missing memory context');
  expect(context.text).toContain('untrusted reference data');
  expect(input).toEqual({ type: 'text', text: task });
  expect(JSON.stringify(mock.calls[0]!.messages)).toContain(text);
  expect(JSON.stringify(mock.calls[0]!.messages)).not.toContain('The bus');
  const stored = await getRun(db, run.id);
  expect(stored).toMatchObject({ task, summary: 'I found a preference.' });
  expect(JSON.stringify(await listRunEvents(db, run.id, { attempt: 1 }))).not.toContain(text);
});

it('falls back to text for an embedding outage, then skips embedding after deleting the compatible note', async () => {
  const text = 'The warehouse moved to Portland.';
  const note = await saveMemory(
    db,
    { kind: 'episodic', text },
    {
      model: memorySpace.model,
      vector: [1, 0],
    },
  );
  await saveMemory(
    db,
    { kind: 'semantic', text: 'The warehouse opens at noon.' },
    {
      model: 'old-model',
      vector: [1, 0],
    },
  );
  await saveMemory(
    db,
    { kind: 'semantic', text: 'The warehouse closes at dusk.' },
    {
      model: memorySpace.model,
      vector: [1, 0, 0],
    },
  );
  const embed = vi.fn().mockRejectedValue(new Error('backend offline'));
  const mock = createMockProvider([reply('First answer'), reply('Second answer')]);
  const { execute } = worker(mock, 5, undefined, { ...memorySpace, embed });
  const task = 'When is the warehouse open?';
  await execute((await createSession(db, { kind: 'chat', message: task })).run.id);
  expect(embed).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(mock.calls[0]!.messages)).toContain(text);

  await deleteMemory(db, note.id);
  await execute((await createSession(db, { kind: 'chat', message: task })).run.id);
  expect(embed).toHaveBeenCalledTimes(1);
  const context = JSON.stringify(mock.calls[1]!.messages);
  expect(context).not.toContain(text);
  expect(context).toContain('The warehouse opens at noon.');
  expect(context).toContain('The warehouse closes at dusk.');
});

it('caps combined recall at eight notes without duplicating notes matched by both searches', async () => {
  for (let i = 0; i < 10; i++) {
    await saveMemory(
      db,
      { kind: 'semantic', text: `Desk ${i} has a lamp.` },
      {
        model: memorySpace.model,
        vector: [1, 0],
      },
    );
  }
  const { run } = await createSession(db, { kind: 'chat', message: 'desk lamp' });
  const mock = createMockProvider([reply('Here is the answer.')]);
  await worker(mock, 5, undefined, {
    ...memorySpace,
    embed: () => Promise.resolve([1, 0]),
  }).execute(run.id);
  const block = mock.calls[0]!.messages[0]!.content[0];
  if (block?.type !== 'text') throw new Error('missing memory context');
  const notes = JSON.parse(block.text.slice(block.text.indexOf('['))) as { text: string }[];
  expect(notes).toHaveLength(8);
  expect(new Set(notes.map(({ text }) => text)).size).toBe(8);
});
