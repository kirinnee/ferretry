import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { RoundTaskSchema } from './rounds.ts';

const Amount = z
  .number()
  .positive()
  .max(1_000_000)
  .refine(value => Number.isSafeInteger(value * 1_000_000), 'whole USD micros');
const MoneyConsentSchema = z.strictObject({
  generation: z.number().int().positive(),
  version: z.number().int().positive(),
  amountUsd: Amount,
});
export type MoneyConsent = z.infer<typeof MoneyConsentSchema>;
const Detach = MoneyConsentSchema.extend({
  ferret: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9_-]+$/u),
});
export const MoneySnapshotSchema = z.strictObject({
  task: RoundTaskSchema,
  generation: z.number().int().positive(),
  version: z.number().int().positive(),
  amountUsd: Amount,
  settingUsd: Amount,
  sentence: z.string(),
  /** A read of current capacity, never approval. Missing on an older response means do not offer Allow. */
  allowAvailable: z.boolean().optional(),
  refusal: z
    .strictObject({
      kind: z.enum(['later', 'unknown', 'needs-yes']),
      scope: z.enum(['run', 'task-day', 'project-day', 'machine-day']).optional(),
      laterAtMs: z.number().optional(),
    })
    .optional(),
});
export type MoneySnapshot = z.infer<typeof MoneySnapshotSchema>;
const Answer = z.strictObject({ ok: z.literal(true), sentence: z.string() });
const names = { task: 'task id' };
export const MoneyEndpoints = endpoints({
  money: endpoint('GET /v1/rounds/:task/money', { response: MoneySnapshotSchema, names }),
  allowMoney: endpoint('POST /v1/rounds/:task/money/allow', {
    request: MoneyConsentSchema,
    response: Answer,
    maxBytes: MAX_TEXT_BODY_BYTES,
    names,
  }),
  detachMoney: endpoint('POST /v1/rounds/:task/money/detach', {
    request: Detach,
    response: Answer,
    maxBytes: MAX_TEXT_BODY_BYTES,
    names,
  }),
});

export const moneyConsentSubject = (task: string, consent: MoneyConsent): string =>
  `${task}:g${String(consent.generation)}:v${String(consent.version)}:usd${String(Math.round(consent.amountUsd * 1_000_000))}`;
