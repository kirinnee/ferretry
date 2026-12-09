/**
 * The rows a loop and a run are read as (PLAN §2.3, §5). Counters are NOT here: a budget's use is derived from `runs`.
 * The vocabularies are lists first and schemas second, so a UI chip and a SQL check read the same words.
 */
import { BoardProjectIdSchema } from '@ferretry/plugin-board/contract';
import { InstantSchema } from '@ferretry/std';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { LoopIdSchema, parseRunId, RunIdSchema } from './ids.ts';
import { LoopFileSchema, MAX_LOOP_GOAL_LENGTH } from './loop-file.ts';

export const LOOP_STATES = ['off', 'on', 'paused', 'halted', 'done'] as const;
export const LoopStateSchema = z.enum(LOOP_STATES);
export type LoopState = z.infer<typeof LoopStateSchema>;

export const RUN_STATES = ['queued', 'starting', 'running', 'done', 'failed', 'skipped', 'stopped'] as const;
export const RunStateSchema = z.enum(RUN_STATES);
export type RunState = z.infer<typeof RunStateSchema>;

/** What the run's ferret reports (`fy loop report --outcome …`); `no-report` is the runner's own word for silence. */
export const RUN_OUTCOMES = ['changed', 'nothing', 'blocked', 'needs-owner', 'done', 'no-report'] as const;
export const RunOutcomeSchema = z.enum(RUN_OUTCOMES);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

/** Why a run did not do its work, or what class a failure was (`haltAfter` counts the same class in a row). */
export const REASON_CLASSES = [
  'timeout',
  'no-report',
  'start-failed',
  /** A worker that never started or ended with no output: retried once without spending a round (PLAN §14 rule 1). */
  'dead-worker',
  'budget',
  'limit',
  'superseded',
  'queue-overflow',
  'stop-rule',
  'loop-off',
  'blocked',
  'error',
] as const;
export const ReasonClassSchema = z.enum(REASON_CLASSES);
export type ReasonClass = z.infer<typeof ReasonClassSchema>;

export const MAX_RUN_REPORT_BYTES = 4 * 1024;

export const LoopRowSchema = z
  .strictObject({
    id: LoopIdSchema,
    /** The file name under `config/loops/`, without `.yaml`. */
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
    title: z.string().min(1).max(120),
    state: LoopStateSchema,
    nextAt: InstantSchema.nullable(),
    failClass: ReasonClassSchema.nullable(),
    failStreak: z.number().int().min(0),
    /** Who made the loop; a ferret may change only loops it or its lead created (PLAN §5). */
    creator: z.union([FerretIdSchema, z.literal('owner')]),
    /** The board project (indexed); equal to `definition.project`. */
    project: BoardProjectIdSchema,
    /** The etag of the file this row was read from. */
    configEtag: z.string().min(1).max(128),
    goal: z.string().min(1).max(MAX_LOOP_GOAL_LENGTH),
    /** The file as parsed, so a screen shows trigger, budget and stop rule from one read. */
    definition: LoopFileSchema,
  })
  .refine(loop => loop.project === loop.definition.project, "a loop row names its definition's project");
export type LoopRow = z.infer<typeof LoopRowSchema>;

export const RunRowSchema = z
  .strictObject({
    runId: RunIdSchema,
    loopId: LoopIdSchema,
    /** The cron slot (`2026-12-09T09:00-08:00`) or `source:entity` (`pr:2871`). */
    triggerKey: z.string().min(1).max(256),
    round: z.number().int().min(1),
    /** 1 for the first try; a retry after a dead worker is 2, 3, …. Unique on `(loop, triggerKey, round, attempt)`. */
    attempt: z.number().int().min(1).max(999),
    sourceEvent: z.string().min(1).max(256).nullable(),
    state: RunStateSchema,
    /** Pre-minted and written BEFORE the start effect; `null` while queued. */
    ferret: FerretIdSchema.nullable(),
    startedAt: InstantSchema.nullable(),
    deadlineAt: InstantSchema.nullable(),
    endedAt: InstantSchema.nullable(),
    outcome: RunOutcomeSchema.nullable(),
    reasonClass: ReasonClassSchema.nullable(),
    /** `null` is "not known", never zero. */
    usd: z.number().min(0).nullable(),
    report: z
      .string()
      .refine(text => new TextEncoder().encode(text).length <= MAX_RUN_REPORT_BYTES, 'a report is at most 4 KiB')
      .nullable(),
  })
  .refine(run => {
    const key = parseRunId(run.runId);
    return key.ok && key.value.loop === run.loopId && key.value.attempt === run.attempt;
  }, 'a run id belongs to its loop and names its attempt');
export type RunRow = z.infer<typeof RunRowSchema>;

/** One page of rows and where the next starts; `nextCursor` is `null` on the last page. */
export interface Page<T> {
  readonly rows: readonly T[];
  readonly nextCursor: string | null;
}

/**
 * What a list row shows beside the loop (PLAN §8.3): today's runs and spend against the loop's effective daily limits, and how
 * the last run ended. One indexed query per page makes it (`runs_loop_started` for the day, `runs_loop_seq` for the last run),
 * so the list's first screen is one request. `usdToday` is `null` when no run of the day reported a cost ("spend unknown"),
 * never zero.
 */
export const LoopSummarySchema = z.strictObject({
  /** Runs STARTED since the viewer's day began (a queued run has not started). */
  runsToday: z.number().int().min(0),
  usdToday: z.number().min(0).nullable(),
  /** The tightest of the loop file, its project and the machine (`effectiveLimits`). */
  runsCap: z.number().int().min(1),
  usdCap: z.number().positive(),
  last: z
    .strictObject({
      state: RunStateSchema,
      outcome: RunOutcomeSchema.nullable(),
      reasonClass: ReasonClassSchema.nullable(),
      endedAt: InstantSchema.nullable(),
    })
    .nullable(),
});
export type LoopSummary = z.infer<typeof LoopSummarySchema>;
