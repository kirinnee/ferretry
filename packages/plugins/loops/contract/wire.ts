/**
 * The rows a loop and a run are read as (PLAN §2.3, §5). Counters are NOT here: a budget's use is derived from `runs`.
 * The vocabularies are lists first and schemas second, so a UI chip and a SQL check read the same words.
 */
import { InstantSchema } from '@ferretry/std';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { LoopIdSchema, parseRunId, RunIdSchema } from './ids.ts';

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

export const LoopRowSchema = z.strictObject({
  id: LoopIdSchema,
  /** The file name under `config/loops/`, without `.yaml`. */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
  title: z.string().min(1).max(120),
  state: LoopStateSchema,
  nextAt: InstantSchema.nullable(),
  failClass: ReasonClassSchema.nullable(),
  failStreak: z.number().int().min(0),
});
export type LoopRow = z.infer<typeof LoopRowSchema>;

export const RunRowSchema = z
  .strictObject({
    runId: RunIdSchema,
    loopId: LoopIdSchema,
    /** The cron slot (`2026-12-09T09:00-08:00`) or `source:entity` (`pr:2871`). */
    triggerKey: z.string().min(1).max(256),
    round: z.number().int().min(1),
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
    return key.ok && key.value.loop === run.loopId;
  }, 'a run id belongs to its loop');
export type RunRow = z.infer<typeof RunRowSchema>;

/** One page of rows and where the next starts; `nextCursor` is `null` on the last page. */
export interface Page<T> {
  readonly rows: readonly T[];
  readonly nextCursor: string | null;
}
