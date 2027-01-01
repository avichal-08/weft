import type { Finding } from '@weft/checks';
import type { ChatSource, PhaseTiming, PublishState, RunMode } from './types.ts';
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const runStatus = pgEnum('run_status', [
  'queued',
  'running',
  'succeeded',
  'failed',
  'error',
  'cancelled',
]);

export const sessionKind = pgEnum('session_kind', ['coding', 'chat']);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    kind: sessionKind('kind').notNull().default('coding'),
    repoUrl: text('repo_url'),
    baseRef: text('base_ref'),
    testCommand: text('test_command'),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

    branch: text('branch'),
    pushedTurn: integer('pushed_turn'),
    pushedSha: text('pushed_sha'),
    publishError: text('publish_error'),
    publishState: text('publish_state').$type<PublishState>(),
    prNumber: integer('pr_number'),
    prUrl: text('pr_url'),
  },
  (t) => [
    index('sessions_updated_idx').on(t.updatedAt.desc()),
    uniqueIndex('sessions_id_kind_idx').on(t.id, t.kind),
    check(
      'sessions_kind_repo_check',
      sql`(${t.kind} = 'coding' and ${t.repoUrl} is not null) or
          (${t.kind} = 'chat' and ${t.repoUrl} is null and ${t.baseRef} is null and ${t.testCommand} is null)`,
    ),
  ],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id'),
    turn: integer('turn'),
    status: runStatus('status').notNull().default('queued'),
    attempt: integer('attempt').notNull().default(0),
    workerId: text('worker_id'),

    kind: sessionKind('kind').notNull().default('coding'),
    repoUrl: text('repo_url'),
    baseRef: text('base_ref'),
    task: text('task').notNull(),
    mode: text('mode').$type<RunMode>().default('code'),
    testCommand: text('test_command'),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),

    steps: integer('steps').notNull().default(0),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),

    summary: text('summary'),
    chatSources: jsonb('chat_sources').$type<ChatSource[]>(),
    diff: text('diff'),
    failureKind: text('failure_kind'),
    failureDetail: text('failure_detail'),
    timings: jsonb('timings').$type<PhaseTiming[]>(),
    checks: jsonb('checks').$type<Finding[]>(),
  },
  (t) => [
    foreignKey({
      name: 'runs_session_kind_fk',
      columns: [t.sessionId, t.kind],
      foreignColumns: [sessions.id, sessions.kind],
    }).onDelete('cascade'),
    check(
      'runs_kind_repo_check',
      sql`(${t.kind} = 'coding' and ${t.repoUrl} is not null and ${t.mode} is not null) or
          (${t.kind} = 'chat' and ${t.sessionId} is not null and ${t.repoUrl} is null and
           ${t.turn} is not null and ${t.baseRef} is null and ${t.testCommand} is null and ${t.mode} is null)`,
    ),
    index('runs_status_created_idx').on(t.status, t.createdAt),
    index('runs_created_idx').on(t.createdAt.desc()),
    uniqueIndex('runs_session_turn_idx').on(t.sessionId, t.turn),
    uniqueIndex('runs_one_active_turn_idx')
      .on(t.sessionId)
      .where(sql`${t.status} in ('queued', 'running')`),
  ],
);

export const runEventType = pgEnum('run_event_type', ['llm', 'tool']);

export const runEvents = pgTable(
  'run_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    seq: integer('seq').notNull(),
    type: runEventType('type').notNull(),
    step: integer('step').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('run_events_run_attempt_seq_idx').on(t.runId, t.attempt, t.seq)],
);

export const commits = pgTable(
  'commits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    turn: integer('turn').notNull(),
    message: text('message').notNull(),
    sha: text('sha'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('commits_session_idx').on(t.sessionId, t.createdAt)],
);

const memoryVector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => JSON.parse(value) as number[],
});

export const memories = pgTable(
  'memories',
  {
    id: uuid().defaultRandom().primaryKey(),
    kind: text({ enum: ['semantic', 'episodic'] }).notNull(),
    text: text().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    embeddingModel: text('embedding_model'),
    embedding: memoryVector(),
    sourceRunId: uuid('source_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  },
  (t) => [
    check('memory_kind', sql`${t.kind} in ('semantic', 'episodic')`),
    check('memory_text_length', sql`char_length(${t.text}) between 1 and 300`),
    check('memory_embedding_pair', sql`(${t.embeddingModel} is null) = (${t.embedding} is null)`),
  ],
);

export const memorySettings = pgTable(
  'memory_settings',
  {
    id: integer().primaryKey().default(1),
    enabled: boolean().notNull().default(false),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
  },
  (t) => [
    check('memory_settings_singleton', sql`${t.id} = 1`),
    check('memory_settings_lease_pair', sql`(${t.leaseToken} is null) = (${t.leaseUntil} is null)`),
  ],
);

export const memoryReviewQueue = pgTable(
  'memory_review_queue',
  {
    runId: uuid('run_id')
      .primaryKey()
      .references(() => runs.id, { onDelete: 'cascade' }),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('memory_review_order_idx').on(t.queuedAt, t.runId)],
);

export const schedules = pgTable(
  'schedules',
  {
    id: uuid().defaultRandom().primaryKey(),
    message: text().notNull(),
    cadence: text({ enum: ['once', 'daily'] }).notNull(),
    firstRunAt: timestamp('first_run_at', { withTimezone: true }).notNull(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('schedules_cadence_check', sql`${t.cadence} in ('once', 'daily')`),
    index('schedules_due_idx')
      .on(t.nextRunAt, t.id)
      .where(sql`${t.pausedAt} is null and ${t.nextRunAt} is not null`),
  ],
);

export const scheduleOccurrences = pgTable(
  'schedule_occurrences',
  {
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => schedules.id),
    intendedAt: timestamp('intended_at', { withTimezone: true }).notNull(),
    runId: uuid('run_id')
      .notNull()
      .unique()
      .references(() => runs.id),
  },
  (t) => [uniqueIndex('schedule_occurrences_time_idx').on(t.scheduleId, t.intendedAt.desc())],
);

export const schema = {
  runStatus,
  sessionKind,
  sessions,
  runs,
  runEventType,
  runEvents,
  commits,
  memories,
  memorySettings,
  memoryReviewQueue,
  schedules,
  scheduleOccurrences,
};
