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
/**
 * Why a spend is not known, as a NAMED reason (never read from a sentence): a ferret left without a figure (nobody reads it again; taking it
 * out helps at once), or something a person can settle: a model without a price, a price list or a ferret's own record that cannot be read, a ferret that could not be ended. Absent: it is only not read yet, or a reason with no name.
 */
const MoneyUnknownBecauseSchema = z.enum([
  'settings',
  'left-unread',
  'price',
  'price-list',
  'inner-agents',
  'agents-unread',
  'record-unread',
  'cannot-end',
  'earlier-conversation',
]);
export type MoneyUnknownBecause = z.infer<typeof MoneyUnknownBecauseSchema>;
export const MoneySnapshotSchema = z.strictObject({
  task: RoundTaskSchema,
  generation: z.number().int().positive(),
  version: z.number().int().positive(),
  amountUsd: Amount,
  settingUsd: Amount,
  sentence: z.string(),
  /** A read of current capacity, never approval. Missing on an older response means do not offer Allow. */
  allowAvailable: z.boolean().optional(),
  /** The run's ferrets are still being stopped: it can be allowed in a few seconds. */
  stopping: z.literal(true).optional(),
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
      because: MoneyUnknownBecauseSchema.optional(),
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
