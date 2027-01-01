import 'server-only';
import { cacheLife } from 'next/cache';
import {
  ACTIVE,
  type Commit,
  type Run,
  type RunEvent,
  type RunMode,
  type RunStatus,
  type Session,
  type SessionSummary,
  type SessionWithTurns,
} from './types';

export const API_URL = process.env.API_URL ?? 'http://localhost:3001';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; body: ApiError };

export type ApiError = {
  error?: string;
  session?: Session;
  run?: Run;
  message?: string;
  issues?: { path: string; message: string }[];
};

const UNREACHABLE: ApiError = {
  error: 'api_unreachable',
  message: "Can't reach the weft API. Is it running?",
};

async function call<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      ...init,
      headers: { 'content-type': 'application/json', ...init?.headers },
    });
  } catch {
    return { ok: false, status: 503, body: UNREACHABLE };
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (res.ok && body !== null) return { ok: true, data: body as T };
  return {
    ok: false,
    status: res.ok ? 502 : res.status,
    body: (body as ApiError | null) ?? { error: `http_${res.status}` },
  };
}

export const getRun = (id: string) => call<{ run: Run }>(`/runs/${encodeURIComponent(id)}`);
export const getRunEvents = (id: string) =>
  call<{ attempt: number; status: string; events: RunEvent[] }>(`/runs/${id}/events?limit=1000`);

type RunEvents = { attempt: number; status: string; events: RunEvent[] };

async function finishedRunEvents(id: string): Promise<RunEvents> {
  'use cache';
  cacheLife('max');
  const res = await getRunEvents(id);
  if (!res.ok) throw new Error(`run ${id} events: ${res.status}`);
  return res.data;
}

export async function runEventsFor(run: {
  id: string;
  status: RunStatus;
}): Promise<ApiResult<RunEvents>> {
  if (ACTIVE.includes(run.status)) return getRunEvents(run.id);
  try {
    return { ok: true, data: await finishedRunEvents(run.id) };
  } catch {
    return getRunEvents(run.id);
  }
}

export const cancelRun = (id: string) =>
  call<{ run: Run }>(`/runs/${id}/cancel`, { method: 'POST' });
export const listSessions = () => call<{ sessions: SessionSummary[] }>('/sessions?limit=50');
export const getSession = (id: string) => call<{ session: SessionWithTurns }>(`/sessions/${id}`);
export const createSession = (body: unknown) =>
  call<{ session: Session; run: Run }>('/sessions', {
    method: 'POST',
    body: JSON.stringify(body),
  });
export const draftCommit = (id: string) =>
  call<{ message: string }>(`/sessions/${id}/commits/draft`, { method: 'POST' });
export const createCommit = (id: string, message: string) =>
  call<{ commit: Commit }>(`/sessions/${id}/commits`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
export const publishSession = (id: string) =>
  call<{ session: Session }>(`/sessions/${id}/publish`, { method: 'POST' });
export const sendMessage = (id: string, message: string, mode?: RunMode) =>
  call<{ run: Run }>(`/sessions/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ message, mode }),
  });

type Memory = {
  id: string;
  kind: 'semantic' | 'episodic';
  text: string;
  createdAt: string;
  embeddingStatus: 'embedded' | 'text_only';
  source: { runId: string; sessionId: string | null; turn: number | null } | null;
};

export const listMemories = () =>
  call<{ memories: Memory[]; automatic: boolean }>('/memories', { cache: 'no-store' });
export const setAutomaticMemory = (enabled: boolean) =>
  call<{ automatic: boolean }>('/memories/automatic', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
export const saveMemory = (body: unknown) =>
  call<{ memory: Memory }>('/memories', { method: 'POST', body: JSON.stringify(body) });
export const deleteMemory = (id: string) =>
  call<{ deleted: true }>(`/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });

type Schedule = {
  id: string;
  message: string;
  cadence: 'once' | 'daily';
  firstRunAt: string;
  nextRunAt: string | null;
  pausedAt: string | null;
  createdAt: string;
};

export type ScheduleOccurrence = {
  intendedAt: string;
  runId: string;
  sessionId: string | null;
  status: RunStatus;
};

type ScheduleWithLatest = Schedule & { latest: ScheduleOccurrence | null };

export const listSchedules = () =>
  call<{ schedules: ScheduleWithLatest[] }>('/schedules', { cache: 'no-store' });
export const createSchedule = (body: unknown) =>
  call<{ schedule: Schedule }>('/schedules', { method: 'POST', body: JSON.stringify(body) });
export const pauseSchedule = (id: string) =>
  call<{ schedule: Schedule }>(`/schedules/${encodeURIComponent(id)}/pause`, { method: 'POST' });

export function listScheduleOccurrences(id: string, before?: string) {
  const query = before === undefined ? '' : `?${new URLSearchParams({ before })}`;
  return call<{
    schedule: Pick<Schedule, 'id' | 'message'>;
    occurrences: ScheduleOccurrence[];
    nextBefore: string | null;
  }>(`/schedules/${encodeURIComponent(id)}/occurrences${query}`, { cache: 'no-store' });
}
