import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { MoneySnapshotSchema } from './money.ts';
import { RoundStartRequestSchema } from './round-run.ts';

export const MoneyContinuationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('hold'), ask: z.string().min(1) }),
  z.strictObject({ kind: z.literal('start'), request: RoundStartRequestSchema }),
]);
export type MoneyContinuation = z.infer<typeof MoneyContinuationSchema>;
export const MoneyRecoveryRunSchema = z.strictObject({
  task: z.string(),
  generation: z.number().int().positive(),
  title: z.string(),
  folder: z.string(),
  state: z.enum(['held', 'allowed', 'answered', 'unreadable']),
  sentence: z.string(),
  usedUsd: z.number().nonnegative().optional(),
  limitUsd: z.number().positive().optional(),
  stoppedAt: z.number().optional(),
  recovery: z.enum(['spec', 'day', 'count', 'stopping', 'unknown', 'settled', 'waiting-spec', 'task']).optional(),
  money: MoneySnapshotSchema.optional(),
  continuation: MoneyContinuationSchema.optional(),
  hold: z.strictObject({ ask: z.string() }).optional(),
  canChangeTask: z.boolean().optional(),
  /** The lead that holds the task, when it has ENDED: a message from Loops never starts a stopped ferret, so only a person writing to it does. */
  lead: z.strictObject({ id: z.string(), name: z.string(), ended: z.boolean() }).optional(),
  members: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});
export type MoneyRecoveryRun = z.infer<typeof MoneyRecoveryRunSchema>;
export const MoneyRecoverySchema = z.strictObject({
  key: z.string(),
  scope: z.enum(['run', 'task-day', 'project-day', 'machine-day', 'unknown']),
  sentence: z.string(),
  resetsAtMs: z.number(),
  timeZone: z.string(),
  setBy: z.enum(['loop', 'project', 'machine', 'spec']).optional(),
  runs: z.array(MoneyRecoveryRunSchema),
});
export type MoneyRecovery = z.infer<typeof MoneyRecoverySchema>;
export const MoneyRecoveryEndpoints = endpoints({
  moneyRecovery: endpoint('GET /v1/rounds/money-stops/:key', {
    response: MoneyRecoverySchema,
    names: { key: 'money stop' },
  }),
});
