import {
  addTurn,
  cancelRun,
  claimRun,
  completeRun,
  createSession,
  getRun,
  listRunEvents,
} from '@weft/db';
import { reset, testDb, type TestDb } from '@weft/db/testing';
import {
  createMockProvider,
  LLMError,
  type CompletionRequest,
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
