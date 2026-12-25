import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { RoundTaskSchema } from './rounds.ts';

// A valid USD representation such as 1.000001 can multiply back to 1000000.9999999999.
// Compare its canonical whole-micro round trip, for both consent and the read-only remainder.
const wholeUsdMicros = (value: number): boolean => value === Math.round(value * 1_000_000) / 1_000_000;
const Amount = z.number().positive().max(1_000_000).refine(wholeUsdMicros, 'whole USD micros');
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
  /** Capacity of the new run after all overlapping day spend; independent of the consent amount. */
  leftUsd: z.number().nonnegative().max(1_000_000).refine(wholeUsdMicros, 'whole USD micros').optional(),
  refusal: z
    .strictObject({
      kind: z.enum(['later', 'unknown', 'needs-yes']),
      scope: z.enum(['run', 'task-day', 'project-day', 'machine-day']).optional(),
      laterAtMs: z.number().optional(),
      setBy: z.enum(['loop', 'project', 'machine', 'spec']).optional(),
      usedUsd: z.number().nonnegative().optional(),
      limitUsd: z.number().positive().optional(),
      /** The door's own word that this refusal passes by itself (a start may wait in the line): absent = final. */
      passes: z.literal(true).optional(),
      /** How many ferrets LEFT with a partial figure inside this limit: their reserve stays all day, so the words say "could not be read". */
      closed: z.number().int().positive().optional(),
      /** The unknown is a settled floor (a ferret went on in a new conversation): asking again changes nothing, the stop and its closing are the way on. */
      settled: z.literal(true).optional(),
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
