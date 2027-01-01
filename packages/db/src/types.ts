import type { Finding } from '@weft/checks';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { commits, runEvents, runs, schema, sessions } from './schema.ts';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Run = typeof runs.$inferSelect;
export type NewRun = typeof runs.$inferInsert;
export type RunStatus = Run['status'];

export type CreateRunInput = {
  repoUrl: string;
  task: string;
  testCommand?: string;
  baseRef?: string;
  config?: Record<string, unknown>;
};

export type ListRunsOptions = {
  status?: RunStatus;
  limit?: number;
};

export type RunUsage = {
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
};

export type ChatSource = { id: string; url: string; title: string };

export type CompleteRunInput = Partial<RunUsage> & {
  status: 'succeeded' | 'failed' | 'error';
  summary?: string;
  chatSources?: ChatSource[];
  diff?: string;
  failureKind?: string;
  failureDetail?: string;
  timings?: PhaseTiming[];
  checks?: Finding[];
};

export type PhaseTiming = { phase: string; ms: number };

export type PublishState = 'queued' | 'pushing' | 'pushed' | 'failed';

export type SessionKind = Run['kind'];

export type RunMode = 'code' | 'ask';

export type RunEvent = typeof runEvents.$inferSelect;
export type RunEventType = RunEvent['type'];

export type NewRunEvent = {
  seq: number;
  type: RunEventType;
  step: number;
  data: Record<string, unknown>;
};

export type ListRunEventsOptions = {
  attempt: number;
  afterSeq?: number;
  limit?: number;
};

export type Session = typeof sessions.$inferSelect;

export type CreateSessionInput = {
  message: string;
  config?: Record<string, unknown>;
} & (
  | { kind: 'chat'; repoUrl?: never; baseRef?: never; testCommand?: never; mode?: never }
  | { kind?: 'coding'; repoUrl: string; baseRef?: string; testCommand?: string; mode?: RunMode }
);

export type SessionSummary = Session & {
  turns: number;
  lastStatus: RunStatus | null;
};

export type Commit = typeof commits.$inferSelect;

export type SessionWithTurns = Session & { turns: Run[]; commits: Commit[] };

export type AddTurnResult =
  { ok: true; run: Run } | { ok: false; reason: 'not_found' | 'busy' | 'invalid_mode' };
