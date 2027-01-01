import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  appendRunEvents,
  claimDueSchedule,
  claimRun,
  completeRun,
  getRun,
  getSession,
  recordPullRequest,
  recallMemories,
  type Memory,
} from '@weft/db';
import { reset, testDb, type TestDb } from '@weft/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockProvider, type Embedder } from '@weft/llm';
import type { PublishJobData } from '@weft/queue';
import { createApp } from '../src/app.ts';
import { fakeLive } from './fake-live.ts';

let db: TestDb;
let server: Server;
let base: string;
let queued: string[];
let published: PublishJobData[];
let queueDown: boolean;
let checks: Record<string, boolean>;
const embed = vi.fn((text: string) =>
  text.includes('outage')
    ? Promise.reject(new Error('private provider failure'))
    : Promise.resolve([1, 0]),
);

function createTestApp(embedder?: Embedder) {
  return createApp({
    db,
    embedder,
    enqueue: (runId) => {
      if (queueDown) return Promise.reject(new Error('redis down'));
      queued.push(runId);
      return Promise.resolve();
    },
    enqueuePublish: (job) => {
      published.push(job);
      return Promise.resolve();
    },
    createLLM: () =>
      createMockProvider(() => ({ content: [{ type: 'text', text: 'Add isBlank helper' }] })),
    ready: () => Promise.resolve(checks),
    live: () => fakeLive().reader(),
  });
}

beforeAll(async () => {
  db = await testDb();
  server = createTestApp({ model: 'fixture', dimensions: 2, embed }).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(async () => {
  await reset(db);
  embed.mockClear();
  queued = [];
  published = [];
  queueDown = false;
  checks = { db: true, redis: true };
});

type ApiRun = { id: string; status: string; [key: string]: unknown };
type ApiSession = {
  id: string;
  title: string;
  turns?: ApiRun[] | number;
  lastStatus?: string | null;
  [key: string]: unknown;
};

type Body = {
  run?: ApiRun;
  session?: ApiSession;
  sessions?: ApiSession[];
  runs?: ApiRun[];
  error?: string;
  issues?: { path: string; message: string }[];
  [key: string]: unknown;
};

const runOf = (body: Body) => body.run!;
const idsOf = (body: Body) => body.runs!.map((r) => r.id);

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as Body };
}

const post = (path: string, body: unknown) =>
  api(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

const valid = {
  repoUrl: 'https://github.com/avichal-08/weft-fixture',
  task: 'Make the failing test pass',
  testCommand: 'npm test',
};

describe('schedule operations', () => {
  const input = {
    cadence: 'daily',
    message: 'Check the news',
    firstRunAt: '2026-05-01T09:30:00Z',
  };

  it('creates, lists, and pauses a schedule without invoking the run queue', async () => {
    queueDown = true;
    const created = await post('/schedules', input);
    expect(created.status).toBe(201);
    const schedule = created.body.schedule as { id: string };
    expect(schedule).toMatchObject({ cadence: 'daily', nextRunAt: '2026-05-01T09:30:00.000Z' });

    const listed = await api('/schedules');
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect(listed.body.schedules).toEqual([{ ...schedule, latest: null }]);
    expect((await post(`/schedules/${schedule.id}/pause`, {})).status).toBe(200);
    const paused = (await api('/schedules')).body.schedules as { pausedAt: string | null }[];
    expect(paused).toMatchObject([{ id: schedule.id, nextRunAt: null, latest: null }]);
    expect(paused[0]?.pausedAt).toBeTypeOf('string');
    expect((await post('/schedules/164e1241-f835-491c-895e-63bb9dca51bc/pause', {})).status).toBe(
      404,
    );
  });

  it('keeps both daily results reachable after the later occurrence runs', async () => {
    const created = await post('/schedules', input);
    expect(created.status).toBe(201);
    const { id } = created.body.schedule as { id: string };

    async function finishOccurrence(time: string, summary: string) {
      const intendedAt = new Date(time);
      const runId = (await claimDueSchedule(db, intendedAt))!;
      const attempt = (await claimRun(db, runId, 'test-worker'))!;
      expect(await completeRun(db, runId, attempt, { status: 'succeeded', summary })).toBe(true);
      const run = (await getRun(db, runId))!;
      return {
        intendedAt: intendedAt.toISOString(),
        runId,
        sessionId: run.sessionId,
        status: run.status,
      };
    }

    const first = await finishOccurrence(input.firstRunAt, 'First result');
    const latest = await finishOccurrence('2026-05-02T09:30:00Z', 'Later result');
    expect((await post(`/schedules/${id}/pause`, {})).status).toBe(200);
    expect((await api('/schedules')).body.schedules).toMatchObject([
      { id, nextRunAt: null, latest },
    ]);

    const history = `/schedules/${id}/occurrences?limit=1`;
    const newestPage = await api(history);
    expect(newestPage.status).toBe(200);
    expect(newestPage.body).toMatchObject({ occurrences: [latest], nextBefore: latest.intendedAt });
    const { nextBefore } = newestPage.body as { nextBefore: string };
    const olderPage = await api(`${history}&before=${encodeURIComponent(nextBefore)}`);
    expect(olderPage.status).toBe(200);
    expect(olderPage.body).toMatchObject({ occurrences: [first], nextBefore: null });

    const [firstChat, latestChat] = await Promise.all([
      api(`/sessions/${first.sessionId}`),
      api(`/sessions/${latest.sessionId}`),
    ]);
    expect(firstChat.body.session).toMatchObject({
      turns: [{ id: first.runId, summary: 'First result' }],
    });
    expect(latestChat.body.session).toMatchObject({
      turns: [{ id: latest.runId, summary: 'Later result' }],
    });
  });

  it('requires a UTC timestamp and a repo-free prompt', async () => {
    for (const body of [
      { ...input, firstRunAt: '2026-05-01T09:30:00+01:00' },
      { ...input, firstRunAt: '2026-05-01T09:30:00' },
      { ...input, firstRunAt: '2026-02-30T09:30:00Z' },
      { ...input, firstRunAt: '0000-01-01T00:00:00Z' },
      { ...input, cadence: 'weekly' },
      { ...input, message: ' ' },
      { ...input, repoUrl: valid.repoUrl },
    ]) {
      expect((await post('/schedules', body)).status).toBe(400);
    }
  });
});

describe('POST /runs', () => {
  it('creates a queued run and enqueues it', async () => {
    const res = await post('/runs', { ...valid, config: { provider: 'gemini', maxSteps: 20 } });

    expect(res.status).toBe(201);
    expect(res.body.run).toMatchObject({
      status: 'queued',
      task: valid.task,
      config: { maxSteps: 20 },
    });
    expect(res.headers.get('location')).toBe(`/runs/${runOf(res.body).id}`);
    expect(queued).toEqual([runOf(res.body).id]);
  });

  it.each([
    ['a missing task', { repoUrl: valid.repoUrl, testCommand: 'x' }, 'task'],
    ['a non-https repo url', { ...valid, repoUrl: 'ftp://example.com/r' }, 'repoUrl'],
    ['an unknown field', { ...valid, sudo: true }, ''],
    ['an out-of-range budget', { ...valid, config: { maxSteps: 1000 } }, 'config.maxSteps'],
    ['a blank task', { ...valid, task: '   ' }, 'task'],
  ])('rejects %s', async (_name, body, path) => {
    const res = await post('/runs', body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_request');
    expect(res.body.issues!.map((i) => i.path)).toContain(path);
    expect(queued).toEqual([]);
  });

  it('rejects malformed json', async () => {
    const res = await post('/runs', '{"task": ');
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_json' } });
  });

  it('keeps the run and answers 503 when the queue is down', async () => {
    queueDown = true;
    const res = await post('/runs', valid);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('queue_unavailable');
    expect((await getRun(db, runOf(res.body).id))?.status).toBe('queued');
  });
});

describe('GET /runs', () => {
  it('lists newest first and filters by status', async () => {
    const a = runOf((await post('/runs', valid)).body);
    const b = runOf((await post('/runs', valid)).body);
    await post(`/runs/${a.id}/cancel`, {});

    expect(idsOf((await api('/runs')).body)).toEqual([b.id, a.id]);
    expect(idsOf((await api('/runs?status=cancelled')).body)).toEqual([a.id]);
  });

  it('validates query parameters', async () => {
    expect((await api('/runs?limit=0')).status).toBe(400);
    expect((await api('/runs?status=weird')).status).toBe(400);
  });
});

describe('GET /runs/:id', () => {
  it('returns one run', async () => {
    const created = runOf((await post('/runs', valid)).body);
    const res = await api(`/runs/${created.id}`);
    expect(res).toMatchObject({ status: 200, body: { run: { id: created.id } } });
  });

  it('answers 404 for an unknown id and 400 for a malformed one', async () => {
    expect((await api('/runs/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api('/runs/not-a-uuid')).status).toBe(400);
  });
});

describe('GET /runs/:id/events', () => {
  const llm = (seq: number) => ({
    seq,
    type: 'llm' as const,
    step: seq + 1,
    data: { text: `s${seq}` },
  });

  it('returns the current attempt by default, and pages with afterSeq', async () => {
    const run = runOf((await post('/runs', valid)).body);
    await claimRun(db, run.id, 'w1');
    await claimRun(db, run.id, 'w2');
    await appendRunEvents(db, run.id, 1, [llm(0)]);
    await appendRunEvents(db, run.id, 2, [llm(0), llm(1), llm(2)]);

    const all = await api(`/runs/${run.id}/events`);
    expect(all.body).toMatchObject({ attempt: 2, status: 'running' });
    expect((all.body.events as { seq: number }[]).map((e) => e.seq)).toEqual([0, 1, 2]);

    const newer = await api(`/runs/${run.id}/events?afterSeq=0`);
    expect((newer.body.events as { seq: number }[]).map((e) => e.seq)).toEqual([1, 2]);

    const old = await api(`/runs/${run.id}/events?attempt=1`);
    expect(old.body).toMatchObject({ attempt: 1, events: [{ seq: 0, data: { text: 's0' } }] });
  });

  it('answers 404 for unknown runs and 400 for bad queries', async () => {
    expect((await api('/runs/00000000-0000-4000-8000-000000000000/events')).status).toBe(404);
    const run = runOf((await post('/runs', valid)).body);
    expect((await api(`/runs/${run.id}/events?limit=0`)).status).toBe(400);
  });
});

describe('sessions', () => {
  const start = { repoUrl: valid.repoUrl, message: 'Why do the tests fail?', baseRef: 'bug/x' };

  async function finish(runId: string) {
    const attempt = (await claimRun(db, runId, 'w'))!;
    await completeRun(db, runId, attempt, { status: 'succeeded', summary: 'answered' });
  }

  it('starts a session with its first turn and enqueues it', async () => {
    const res = await post('/sessions', start);
    expect(res.status).toBe(201);
    expect(res.body.session).toMatchObject({
      title: start.message,
      baseRef: 'bug/x',
      testCommand: null,
    });
    expect(res.body.run).toMatchObject({ turn: 1, task: start.message, status: 'queued' });
    expect(res.headers.get('location')).toBe(`/sessions/${res.body.session!.id}`);
    expect(queued).toEqual([res.body.run!.id]);
  });

  it('holds a conversation: busy while working, next turn after', async () => {
    const { session, run } = (await post('/sessions', start)).body;

    const early = await post(`/sessions/${session!.id}/messages`, { message: 'and?' });
    expect(early).toMatchObject({ status: 409, body: { error: 'busy' } });

    await finish(run!.id);
    const next = await post(`/sessions/${session!.id}/messages`, { message: 'Now fix it' });
    expect(next).toMatchObject({ status: 201, body: { run: { turn: 2, task: 'Now fix it' } } });
    expect(queued).toEqual([run!.id, next.body.run!.id]);

    expect(next.body.run).toMatchObject({ mode: 'code' });

    const full = await api(`/sessions/${session!.id}`);
    expect((full.body.session!.turns as ApiRun[]).map((t) => [t.turn, t.status])).toEqual([
      [1, 'succeeded'],
      [2, 'queued'],
    ]);
  });

  it('lists sessions, most recent first', async () => {
    const a = (await post('/sessions', { ...start, message: 'first chat' })).body;
    await post('/sessions', { ...start, message: 'second chat' });
    await finish(a.run!.id);
    await post(`/sessions/${a.session!.id}/messages`, { message: 'back to the first' });

    const list = (await api('/sessions')).body.sessions!;
    expect(list.map((s) => [s.title, s.turns, s.lastStatus])).toEqual([
      ['first chat', 2, 'queued'],
      ['second chat', 1, 'queued'],
    ]);
  });

  it('validates input and reports unknown sessions', async () => {
    expect((await post('/sessions', { ...start, message: '  ' })).status).toBe(400);
    expect((await post('/sessions', { repoUrl: valid.repoUrl })).status).toBe(400);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await api(`/sessions/${unknown}`)).status).toBe(404);
    expect((await post(`/sessions/${unknown}/messages`, { message: 'hi' })).status).toBe(404);
    expect((await post(`/sessions/${unknown}/messages`, {})).status).toBe(400);
    expect(
      (await post(`/sessions/${unknown}/messages`, { message: 'hi', mode: 'plan' })).status,
    ).toBe(400);
  });

  it('answers 503 but keeps the session when the queue is down', async () => {
    queueDown = true;
    const res = await post('/sessions', start);
    expect(res.status).toBe(503);
    expect((await getRun(db, res.body.run!.id))?.status).toBe('queued');
  });
});

describe('POST /sessions/:id/publish', () => {
  async function chatWith(outcome: Parameters<typeof completeRun>[3]) {
    const { session, run } = (
      await post('/sessions', {
        repoUrl: 'https://github.com/avichal-08/weft-playground',
        message: 'Fix the cache',
      })
    ).body;
    const attempt = (await claimRun(db, run!.id, 'w'))!;
    await completeRun(db, run!.id, attempt, outcome);
    return session!.id;
  }

  it('asks for a commit first, then queues a publish that opens a pull request', async () => {
    const id = await chatWith({ status: 'succeeded', diff: 'diff --git a/a b/a\n' });
    expect(await post(`/sessions/${id}/publish`, {})).toMatchObject({
      status: 409,
      body: { error: 'uncommitted', message: 'commit your changes before opening a pull request' },
    });
    await post(`/sessions/${id}/commits`, { message: 'Change a' });
    const res = await post(`/sessions/${id}/publish`, {});
    expect(res.status).toBe(202);
    expect(res.body.session).toMatchObject({ publishState: 'queued' });
    expect(published).toEqual([{ sessionId: id, turn: 1, openPullRequest: true }]);
  });

  it("refuses while the latest turn's tests fail, with the reason", async () => {
    const id = await chatWith({ status: 'failed', failureKind: 'tests_failed', diff: 'd' });
    const res = await post(`/sessions/${id}/publish`, {});
    expect(res).toMatchObject({
      status: 409,
      body: {
        error: 'not_publishable',
        message: "the latest turn's tests fail, so there is nothing to publish yet",
      },
    });
    expect(published).toEqual([]);
  });

  it('404s for an unknown chat', async () => {
    const res = await post('/sessions/00000000-0000-4000-8000-000000000000/publish', {});
    expect(res.status).toBe(404);
  });
});

describe('commits', () => {
  async function chatWith(diff: string) {
    const { session, run } = (
      await post('/sessions', {
        repoUrl: 'https://github.com/avichal-08/weft-playground',
        message: 'Add isBlank',
      })
    ).body;
    const attempt = (await claimRun(db, run!.id, 'w'))!;
    await completeRun(db, run!.id, attempt, { status: 'succeeded', diff });
    return session!.id;
  }
  const diff =
    'diff --git a/src/strings.js b/src/strings.js\n--- a/src/strings.js\n+++ b/src/strings.js\n@@ -1 +1 @@\n-a\n+b\n';

  it('drafts a message, then saves the edited one', async () => {
    const id = await chatWith(diff);
    const draft = await post(`/sessions/${id}/commits/draft`, {});
    expect(draft).toMatchObject({ status: 200, body: { message: 'Add isBlank helper' } });

    const saved = await post(`/sessions/${id}/commits`, { message: '  Add isBlank to strings  ' });
    expect(saved.status).toBe(201);
    expect((await getSession(db, id))?.commits.map((c) => [c.turn, c.message])).toEqual([
      [1, 'Add isBlank to strings'],
    ]);
    expect(published).toEqual([]);

    const again = await post(`/sessions/${id}/commits/draft`, {});
    expect(again).toMatchObject({
      status: 409,
      body: { error: 'nothing_to_commit', message: 'nothing has changed since the last commit' },
    });
  });

  it('rejects an empty message', async () => {
    const id = await chatWith(diff);
    expect((await post(`/sessions/${id}/commits`, { message: '   ' })).status).toBe(400);
  });

  it('pushes the commit right away once the chat has a pull request', async () => {
    const id = await chatWith(diff);
    await recordPullRequest(db, id, { prNumber: 2, prUrl: 'https://github.com/x/y/pull/2' });
    await post(`/sessions/${id}/commits`, { message: 'Add isBlank' });
    expect(published).toEqual([{ sessionId: id, turn: 1, openPullRequest: false }]);
  });
});

describe('POST /runs/:id/cancel', () => {
  it('cancels once, then reports the run as finished', async () => {
    const created = runOf((await post('/runs', valid)).body);
    const first = await post(`/runs/${created.id}/cancel`, {});
    expect(first).toMatchObject({ status: 200, body: { run: { status: 'cancelled' } } });
    const second = await post(`/runs/${created.id}/cancel`, {});
    expect(second).toMatchObject({
      status: 409,
      body: { error: 'already_finished', status: 'cancelled' },
    });
  });
});

describe('health', () => {
  it('reports liveness and readiness', async () => {
    expect((await api('/healthz')).status).toBe(200);
    expect(await api('/readyz')).toMatchObject({ status: 200, body: { db: true, redis: true } });
    checks = { db: true, redis: false };
    expect(await api('/readyz')).toMatchObject({ status: 503, body: { redis: false } });
  });

  it('answers unknown routes with json', async () => {
    expect(await api('/nope')).toMatchObject({ status: 404, body: { error: 'not_found' } });
  });
});

describe('repository-free sessions', () => {
  it('serves saved reply and source metadata on the existing chat reads', async () => {
    const created = await post('/sessions', { kind: 'chat', message: 'Search for council news.' });
    const id = runOf(created.body).id;
    const attempt = await claimRun(db, id, 'worker');
    const saved = {
      status: 'succeeded',
      summary: 'Council news [S1](<https://example.org/>)',
      chatSources: [{ id: 'S1', url: 'https://example.org/', title: 'Council news' }],
    } as const;
    await completeRun(db, id, attempt!, { ...saved, chatSources: [...saved.chatSources] });

    const result = await api('/runs/' + id);
    expect(result.body.run).toMatchObject(saved);
    const session = await api('/sessions/' + created.body.session!.id);
    expect(session.body.session?.turns).toMatchObject([saved]);
  });

  it('creates a chat, rejects modes, and allows only one concurrent follow-up', async () => {
    const created = await post('/sessions', { kind: 'chat', message: 'Hello' });
    expect(created.status).toBe(201);
    const { id } = created.body.session!;
    const first = created.body.run!;
    const context = { kind: 'chat', repoUrl: null, baseRef: null, testCommand: null };
    expect(created.body.session).toMatchObject(context);
    expect(first).toMatchObject({ ...context, turn: 1, mode: null });
    expect(queued).toEqual([first.id]);
    expect((await api('/runs/' + first.id)).body.run).toMatchObject(context);
    expect((await api('/sessions')).body.sessions).toEqual([expect.objectContaining(context)]);

    const path = '/sessions/' + id + '/messages';
    for (const mode of ['ask', 'code']) {
      expect((await post(path, { message: 'Follow up', mode })).status).toBe(400);
    }
    expect((await post('/runs/' + first.id + '/cancel', {})).status).toBe(200);
    const responses = await Promise.all([
      post(path, { message: 'Follow up' }),
      post(path, { message: 'Another follow-up' }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(responses.find((response) => response.status === 201)?.body.run).toMatchObject({
      ...context,
      turn: 2,
      mode: null,
    });
  });

  it('rejects repository fields, agent options and credentials on chat requests', async () => {
    for (const fields of [
      { repoUrl: valid.repoUrl },
      { baseRef: null },
      { testCommand: 'npm test' },
      { mode: 'ask' },
      { mode: 'code' },
      { config: { maxSteps: 3 } },
      { config: { apiKey: 'private' } },
    ]) {
      expect((await post('/sessions', { kind: 'chat', message: 'Hi', ...fields })).status).toBe(
        400,
      );
    }
    expect((await post('/runs', { ...valid, kind: 'chat' })).status).toBe(400);
    expect(
      (await post('/sessions', { kind: 'coding', message: 'Missing repository' })).status,
    ).toBe(400);
    expect(queued).toEqual([]);
  });

  it('preserves the saved chat and rejects repository actions even when the queue is down', async () => {
    queueDown = true;
    const created = await post('/sessions', {
      kind: 'chat',
      message: 'Hello',
      config: { provider: 'mock', model: 'mock' },
    });
    expect(created.status).toBe(503);
    expect(created.body.error).toBe('queue_unavailable');
    const { id } = created.body.session!;
    const path = '/sessions/' + id;
    for (const action of ['/commits/draft', '/commits', '/publish']) {
      const response = await post(path + action, { message: 'Save' });
      expect(response).toMatchObject({ status: 409, body: { error: 'coding_only' } });
    }
    const cancelled = await post('/runs/' + created.body.run!.id + '/cancel', {});
    expect(cancelled.status).toBe(200);
    const followUp = await post(path + '/messages', { message: 'Second message' });
    expect(followUp).toMatchObject({
      status: 503,
      body: { error: 'queue_unavailable', run: { kind: 'chat', status: 'queued' } },
    });
    expect(await getSession(db, id)).toMatchObject({
      kind: 'chat',
      turns: [{ status: 'cancelled' }, { id: followUp.body.run!.id }],
      commits: [],
    });
    expect(published).toEqual([]);
  });
});

type ApiMemory = Omit<Memory, 'createdAt'> & { createdAt: string };

const save = (kind: string, text: string, apiBase = base) =>
  fetch(apiBase + '/memories', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, text }),
  });

it('reports embedded and text-only memories on save and list, and preserves text recall after an outage', async () => {
  expect((await save('semantic', 'a'.repeat(301))).status).toBe(400);
  expect((await save('automatic', 'Invalid kind')).status).toBe(400);
  expect((await save('semantic', '  ')).status).toBe(400);
  expect(embed).not.toHaveBeenCalled();

  const embedded = await save('semantic', '🌿'.repeat(300));
  expect(embedded.status).toBe(201);
  const { memory: embeddedNote } = (await embedded.json()) as { memory: ApiMemory };
  expect(embeddedNote.embeddingStatus).toBe('embedded');
  expect(Object.keys(embeddedNote).sort()).toEqual([
    'createdAt',
    'embeddingStatus',
    'id',
    'kind',
    'source',
    'text',
  ]);

  const saved = await save('episodic', '  The warehouse had an outage.  ');
  expect(saved.status).toBe(201);
  const body = (await saved.json()) as { memory: ApiMemory };
  expect(Object.keys(body)).toEqual(['memory']);
  const { memory } = body;
  expect(Object.keys(memory).sort()).toEqual(Object.keys(embeddedNote).sort());
  expect(memory.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(memory.kind).toBe('episodic');
  expect(memory.source).toBeNull();
  expect(memory.text).toBe('The warehouse had an outage.');
  expect(memory.embeddingStatus).toBe('text_only');
  expect(Number.isFinite(Date.parse(memory.createdAt))).toBe(true);
  expect(embed.mock.calls).toEqual([
    ['🌿'.repeat(300), undefined],
    [memory.text, undefined],
  ]);
  const listed = await fetch(base + '/memories');
  expect(listed.headers.get('cache-control')).toBe('no-store');
  const { memories } = (await listed.json()) as { memories: ApiMemory[] };
  expect(memories).toHaveLength(2);
  expect(memories).toContainEqual(memory);
  expect(memories).toContainEqual(embeddedNote);
  expect(await recallMemories(db, 'warehouse')).toMatchObject([{ id: memory.id }]);
  expect((await fetch(base + '/memories/' + memory.id, { method: 'DELETE' })).status).toBe(200);
  expect(await recallMemories(db, 'warehouse')).toEqual([]);
  expect((await fetch(base + '/memories/' + memory.id, { method: 'DELETE' })).status).toBe(404);
});

it('reports a text-only memory on save and list when embeddings are disabled', async () => {
  const disabled = createTestApp().listen(0);
  const disabledBase = `http://localhost:${(disabled.address() as AddressInfo).port}`;
  try {
    const saved = await save('semantic', 'I prefer peppermint tea.', disabledBase);
    expect(saved.status).toBe(201);
    const { memory } = (await saved.json()) as { memory: ApiMemory };
    expect(memory.embeddingStatus).toBe('text_only');
    expect(embed).not.toHaveBeenCalled();
    const listed = await fetch(disabledBase + '/memories');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ memories: [memory], automatic: false });
    expect(await recallMemories(db, 'peppermint')).toMatchObject([{ id: memory.id }]);
  } finally {
    disabled.close();
  }
});

it('defaults automatic memory to off and updates it through the private API', async () => {
  const initial = await api('/memories');
  expect(initial.body).toMatchObject({ memories: [], automatic: false });
  for (const enabled of [true, false]) {
    const changed = await api('/memories/automatic', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
    expect(changed).toMatchObject({ status: 200, body: { automatic: enabled } });
    expect((await api('/memories')).body.automatic).toBe(enabled);
  }
  const invalid = await api('/memories/automatic', {
    method: 'PUT',
    body: JSON.stringify({ enabled: 'true' }),
  });
  expect(invalid.status).toBe(400);
});
