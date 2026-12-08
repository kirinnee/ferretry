/**
 * `config/loops/<slug>.yaml`: a loop's DEFINITION (PLAN §2.3). Files are the source of truth (`docs/config-files.md`); its
 * runs, counters and reports are rows (`wire.ts`), never keys here. Strict at every level: an unknown key is refused, so a
 * typo never silently does nothing. Whether a change LOOSENS is L1's `defineConfig` (it needs the manifest); this file
 * only says what a loop may contain.
 */
import { BoardProjectIdSchema, CardIdSchema, LaneCategorySchema } from '@ferretry/plugin-board/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

export const MAX_LOOP_TITLE_LENGTH = 120;
export const MAX_LOOP_GOAL_LENGTH = 500;
export const MAX_LOOP_BRIEF_LENGTH = 16 * 1024;
/** The ceiling on one run's minutes: a run that needs more than a day is not a run. */
export const MAX_RUN_MINUTES = 24 * 60;

/** Five whitespace-separated cron fields (the loop's own zone). The runner owns what a field means. */
const CronSchema = z.string().regex(/^[0-9*,/\-A-Za-z?]+(?: [0-9*,/\-A-Za-z?]+){4}$/u, 'a cron is five fields');

/** A span the loop waits: `0m`, `10m`, `2h`, `1d`, `30s`. */
const WaitSchema = z.string().regex(/^(?:0|[1-9][0-9]{0,5})[smhd]$/u, 'a wait is a number and s, m, h or d');

/** A source event: `pr.opened`, `ci.failed`, `release.published`. */
const EventNameSchema = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u, 'an event is dotted lowercase');

const FilterSchema = z
  .record(z.string().min(1).max(64), z.union([z.string().max(256), z.number(), z.boolean()]))
  .refine(filter => Object.keys(filter).length <= 16, 'a filter has at most 16 keys');

/** Exactly one trigger. `manual` is `{ manual: true }` so every `on` is an object with one key. */
export const LoopTriggerSchema = z.union([
  z.strictObject({ every: CronSchema }),
  z.strictObject({ event: EventNameSchema, filter: FilterSchema.optional() }),
  z.strictObject({ after: WaitSchema }),
  z.strictObject({ manual: z.literal(true) }),
]);
export type LoopTrigger = z.infer<typeof LoopTriggerSchema>;

const ZoneSchema = z.string().refine(zone => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, 'not a time zone');

/** A runtime NAME (the account model), never a credential. */
const RuntimeNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u);

/** `&F8400`: the card a loop works toward, cited as everywhere else. */
const LoopCardSchema = z
  .string()
  .refine(value => value.startsWith('&') && CardIdSchema.safeParse(value.slice(1)).success);

const positive = z.number().int().min(1).max(1_000_000);

/**
 * A loop's own budget. OPTIONAL, and it only TIGHTENS: the project's settings (`limits.ts`) hold a value for every one of these,
 * so a loop that names none still has minutes, runs and a halt rule, and a value here larger than the project's changes
 * nothing (`effectiveLimits`, `effective.ts`).
 */
export const LoopBudgetSchema = z.strictObject({
  minutes: z.number().int().min(1).max(MAX_RUN_MINUTES).optional(),
  runsPerDay: positive.optional(),
  usdPerDay: z.number().positive().max(1_000_000).optional(),
  /** One run's spend cap; counted only where spend is known. */
  usdPerRun: z.number().positive().max(1_000_000).optional(),
  concurrent: z.number().int().min(1).max(64).optional(),
});

/** A loop's own stop rule. OPTIONAL; `maxRuns` and `haltAfter` only TIGHTEN the project's (`effective.ts`). */
export const LoopStopSchema = z.strictObject({
  /** A card reaching a category, the run outcome `done`, or a date. */
  until: z
    .union([z.templateLiteral(['card.', LaneCategorySchema]), z.literal('outcome.done'), InstantSchema])
    .optional(),
  maxRuns: positive.optional(),
  /** The same failure class this many times in a row halts the loop. */
  haltAfter: positive.optional(),
});

export const LoopReportSchema = z.strictObject({
  card: z.enum(['note', 'none']).default('note'),
  ask: z.enum(['on-trouble', 'every-run', 'never']).default('on-trouble'),
});

export const LoopFileSchema = z.strictObject({
  /** The board project this loop belongs to (the board's own id, or `unfiled`). Moving it is a loosening, held (PLAN §14b). */
  project: BoardProjectIdSchema,
  title: z.string().trim().min(1).max(MAX_LOOP_TITLE_LENGTH),
  goal: z.string().trim().min(1).max(MAX_LOOP_GOAL_LENGTH),
  card: LoopCardSchema.optional(),
  on: LoopTriggerSchema.default({ manual: true }),
  tz: ZoneSchema.optional(),
  runtime: RuntimeNameSchema,
  brief: z.string().min(1).max(MAX_LOOP_BRIEF_LENGTH),
  budget: LoopBudgetSchema.prefault({}),
  stop: LoopStopSchema.prefault({}),
  report: LoopReportSchema.prefault({}),
  /** `true` is a loosening: the owner's switch only (PLAN §5, N9). */
  enabled: z.boolean().default(false),
});
export type LoopFile = z.infer<typeof LoopFileSchema>;
