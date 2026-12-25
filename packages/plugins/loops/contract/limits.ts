/**
 * LOOP LIMITS (PLAN §14b, the owner's ruling on !A695: "let user control, and it should tie to project"). Two files, each a
 * config collection, each written as CONFIG VALUES (the defaults live here once, never as code constants elsewhere):
 *
 *  - `config/loops.yaml`: the ONE machine safety ceiling. User-editable; it exists so a misconfigured project cannot run away.
 *  - `config/loop-projects/<project>.yaml`: a project's loop settings. A project with no file runs on the defaults below.
 *
 * A loop file (`loop-file.ts`) may only TIGHTEN its project's values, and the effective limit is the tightest of the three
 * (`effective.ts`). Raising any number at any level is a loosening held until the owner confirms (L1's `defineConfig`);
 * lowering applies at once. Every number is bounded, so a typo cannot become "no limit".
 */
import { z } from 'zod';
import { MAX_RUN_MINUTES } from './loop-file.ts';
import { RoundsWrittenSchema } from './rounds-settings.ts';

const MAX = 1_000_000;

/** What a repeating loop's run may take when its project's file does not say (nothing starts a repeating loop yet). */
export const DEFAULT_RUN_MINUTES = 30;
const count = (fallback: number) => z.number().int().min(1).max(MAX).default(fallback);
const dollars = (fallback: number) => z.number().positive().max(MAX).default(fallback);

/**
 * `config/loops.yaml`: the machine safety ceiling. The numbers are the study's (!A695), the user edits them.
 */
export const MachineLoopCeilingSchema = z.strictObject({
  /** Dollars a day across every project; counted only where spend is known (a subscription login reports none). */
  usdPerDay: dollars(40),
  /** Runs a day across every project. */
  runsPerDay: count(150),
  /** Runs alive at once on the machine (a guard for this box's load). */
  concurrentRuns: count(8),
  /** Ferret starts per minute on the machine. */
  startsPerMinute: count(2),
  /** Queued runs per loop; past it a trigger is `skipped` and one ask is raised. */
  queueMax: count(50),
  /** The numbers of the rounds for every project that does not name its own (`rounds-settings.ts`). */
  rounds: RoundsWrittenSchema.optional(),
});
export type MachineLoopCeiling = z.infer<typeof MachineLoopCeilingSchema>;

/** An empty `loops.yaml` reads as this. Derived from the schema, so the defaults are written once. */
export const DEFAULT_MACHINE_LOOP_CEILING: MachineLoopCeiling = MachineLoopCeilingSchema.parse({});

/**
 * `config/loop-projects/<project>.yaml`: one project's loop settings. The defaults are what a new project starts with
 * (!A695 study); the user edits them. `usdPerDay` and `runsPerDay` for the WHOLE project are absent until set, and then only
 * the machine ceiling holds.
 */
export const ProjectLoopSettingsSchema = z.strictObject({
  /** What ONE run may spend. */
  run: z
    .strictObject({
      /**
       * The only wall clock a REPEATING loop's run has: the runner stops the ferret at `now + minutes`; absent means {@link DEFAULT_RUN_MINUTES}.
       * It is optional on purpose: a file that does NOT name it bounds no round role (a builder has its 90 minutes, a reviewer 45),
       * and a file that names it, 30 included, bounds them to that number. A default here could not tell the two apart.
       */
      minutes: z.number().int().min(1).max(MAX_RUN_MINUTES).optional(),
      /** Counted only where spend is known. */
      usd: dollars(3),
    })
    .prefault({}),
  /** What ONE loop of this project may use, when its own file names less. */
  perLoop: z
    .strictObject({
      usdPerDay: dollars(5),
      runsPerDay: count(8),
      /** Rounds per trigger key (5 rounds per PR). */
      maxRuns: count(5),
      /** Runs of one loop alive at once. */
      concurrent: z.number().int().min(1).max(64).default(1),
    })
    .prefault({}),
  /** Runs of this project alive at once. */
  concurrentRuns: count(4),
  /** The same failure class this many times in a row halts a loop (per key and loop-wide). */
  haltAfter: count(2),
  /** Loops of this project halting with one class within an hour pause every loop of it and raise one ask. */
  selfHalt: count(3),
  /** The whole project's spend a day; absent means only the machine ceiling. */
  usdPerDay: z.number().positive().max(MAX).optional(),
  /** The whole project's runs a day; absent means only the machine ceiling. */
  runsPerDay: z.number().int().min(1).max(MAX).optional(),
  /** This project's own numbers of the rounds: each REPLACES the computer's (`rounds-settings.ts`). */
  rounds: RoundsWrittenSchema.optional(),
});
export type ProjectLoopSettings = z.infer<typeof ProjectLoopSettingsSchema>;

/** A project with no file reads as this. */
export const DEFAULT_PROJECT_LOOP_SETTINGS: ProjectLoopSettings = ProjectLoopSettingsSchema.parse({});
