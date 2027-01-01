import { z } from 'zod';

const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'error', 'cancelled'] as const;

const providerFields = {
  provider: z.enum(['mock', 'anthropic', 'openai', 'gemini', 'openrouter']).optional(),
  model: z.string().min(1).max(200).optional(),
};

const repoFields = {
  repoUrl: z.url({ protocol: /^(https|file)$/ }),
  baseRef: z.string().trim().min(1).max(200).optional(),
  config: z
    .strictObject({
      ...providerFields,
      maxSteps: z.number().int().min(1).max(100).optional(),
      tokenBudget: z.number().int().min(10_000).max(5_000_000).optional(),
    })
    .default({}),
};

const message = z.string().trim().min(1).max(20_000);
const mode = z.enum(['code', 'ask']).optional();

export const createRunBody = z.strictObject({
  ...repoFields,
  task: z.string().trim().min(1).max(10_000),
  testCommand: z.string().trim().min(1).max(1000),
});

export const createSessionBody = z.preprocess(
  (input) => {
    if (
      typeof input === 'object' &&
      input !== null &&
      !Array.isArray(input) &&
      !('kind' in input)
    ) {
      return { ...input, kind: 'coding' };
    }
    return input;
  },
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('coding'),
      ...repoFields,
      message,
      mode,
      testCommand: z.string().trim().min(1).max(1000).optional(),
    }),
    z.strictObject({
      kind: z.literal('chat'),
      message,
      config: z.strictObject(providerFields).default({}),
    }),
  ]),
);

const utcDateTime = z.iso
  .datetime()
  .transform((value) => new Date(value))
  .refine((date) => date.getUTCFullYear() >= 1, 'Enter a valid UTC date and time.');

export const createScheduleBody = z.strictObject({
  message: message.refine((text) => !text.includes('\0')),
  cadence: z.enum(['once', 'daily']),
  firstRunAt: utcDateTime,
});

export const listScheduleOccurrencesQuery = z.object({
  before: utcDateTime.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const sendMessageBody = z.strictObject({ message, mode });

export const commitBody = z.strictObject({ message: z.string().trim().min(1).max(5000) });

export const listSessionsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const listRunsQuery = z.object({
  status: z.enum(RUN_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const runIdParam = z.object({ id: z.uuid() });

export const listEventsQuery = z.object({
  attempt: z.coerce.number().int().min(1).optional(),
  afterSeq: z.coerce.number().int().min(-1).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});

export const streamQuery = z.object({
  attempt: z.coerce.number().int().min(0).optional(),
  after: z.coerce.number().int().min(-1).optional(),
});

export const definedOnly = <T extends Record<string, unknown>>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
