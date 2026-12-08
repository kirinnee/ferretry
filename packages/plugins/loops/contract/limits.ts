/**
 * `config/loops.yaml`: what the whole machine allows loops to do (PLAN §2.3, rv1 H5). The defaults are the owner-question
 * answers (Q1, Q2) written as CONFIG VALUES, not code constants: the owner changes them in the file, and raising any of
 * them is a loosening held until the owner confirms (L1's `defineConfig`). Every number here is a PLACEHOLDER until the owner
 * picks on !A695.
 */
import { z } from 'zod';

const count = (fallback: number) => z.number().int().min(1).max(1_000_000).default(fallback);

export const LoopsLimitsSchema = z.strictObject({
  /** Runs alive at once, machine-wide. */
  concurrentRuns: count(4),
  /** Ferret starts per minute, machine-wide. */
  startsPerMinute: count(2),
  /** Placeholder until the owner picks on !A695. */
  runsPerDay: count(100),
  /** Counted only where spend is known (a subscription login reports none). Placeholder until the owner picks on !A695. */
  usdPerDay: z.number().positive().max(1_000_000).default(20),
  /** Queued runs per loop; past it a trigger is `skipped` and one ask is raised. */
  queueMax: count(50),
  /** What a loop gets when its own budget names none. */
  perLoop: z
    .strictObject({
      /** Placeholder until the owner picks on !A695. */
      usdPerDay: z.number().positive().max(1_000_000).default(5),
      /** Placeholder until the owner picks on !A695. */
      runsPerDay: count(8),
      /** Counted only where spend is known; placeholder until the owner picks on !A695. */
      usdPerRun: z.number().positive().max(1_000_000).default(3),
    })
    .prefault({}),
});
export type LoopsLimits = z.infer<typeof LoopsLimitsSchema>;

/** An empty `loops.yaml` reads as this. Derived from the schema, so the defaults are written once. */
export const DEFAULT_LOOPS_LIMITS: LoopsLimits = LoopsLimitsSchema.parse({});
