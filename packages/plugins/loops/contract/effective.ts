/**
 * THE EFFECTIVE LIMIT (PLAN §14b): for every value, the tightest of the loop file, the project's settings and the machine
 * ceiling, and WHICH level set it, so a refused run can say "your project's $3 a run" rather than "a limit". Pure: it reads
 * three parsed documents and nothing else. A loop file only tightens, so a loop value larger than its project's is ignored.
 * On a tie the OUTERMOST level is named (machine, then project): it is the one that must move for the limit to loosen.
 */
import { DEFAULT_RUN_MINUTES, type MachineLoopCeiling, type ProjectLoopSettings } from './limits.ts';
import type { LoopFile } from './loop-file.ts';

export type LimitLevel = 'loop' | 'project' | 'machine';

export interface Limit {
  readonly value: number;
  readonly setBy: LimitLevel;
}

/**
 * What the runner enforces for one loop. Every field but the money has a value (a loop with no budget still has minutes); money that is absent has no limit.
 * Each field is compared against ONE count, named on it: THIS LOOP's, THIS PROJECT's, or THE WHOLE MACHINE's (every
 * project together). The runner admits a run only when every count is under its field; a screen shows the field as is
 * (the per-loop day values are already the smallest of loop, project and machine).
 */
export interface EffectiveLimits {
  /** `deadline_at = now + runMinutes`. */
  readonly runMinutes: Limit;
  /** Compared against this run's spend. */
  readonly runUsd: Limit | undefined;
  /** Compared against this loop's spend in the day (already capped by the project's and the machine's). */
  readonly loopUsdPerDay: Limit | undefined;
  /** Compared against this loop's runs started in the day (already capped likewise). */
  readonly loopRunsPerDay: Limit;
  /** Compared against this loop's rounds for one trigger key. */
  readonly maxRuns: Limit;
  /** Compared against this loop's runs alive at once. */
  readonly loopConcurrent: Limit;
  /** Compared against this loop's runs failing with the same class in a row. */
  readonly haltAfter: Limit;
  /** Compared against this PROJECT's runs alive at once (every loop of it). */
  readonly projectConcurrentRuns: Limit;
  /** Compared against this PROJECT's spend in the day. */
  readonly projectUsdPerDay: Limit | undefined;
  /** Compared against this PROJECT's runs started in the day. */
  readonly projectRunsPerDay: Limit;
  /** Compared against the WHOLE MACHINE's runs alive at once, all projects summed. Always `setBy: 'machine'`. */
  readonly machineConcurrentRuns: Limit;
  /** Compared against the WHOLE MACHINE's spend in the day, all projects summed. Always `setBy: 'machine'`. */
  readonly machineUsdPerDay: Limit | undefined;
  /** Compared against the WHOLE MACHINE's runs started in the day, all projects summed. Always `setBy: 'machine'`. */
  readonly machineRunsPerDay: Limit;
  /** Compared against the WHOLE MACHINE's ferret starts in the last minute (a count of every loop). */
  readonly startsPerMinute: Limit;
  /** Compared against THIS LOOP's queued runs. */
  readonly queueMax: Limit;
  /** Compared against loops of this PROJECT halting with one class within an hour. */
  readonly selfHalt: Limit;
}

type Candidate = readonly [LimitLevel, number | undefined];

/** The smallest present candidate, or none. They are listed OUTERMOST first, so a tie names the outermost level. */
const smallest = (...candidates: readonly Candidate[]): Limit | undefined => {
  let best: Limit | undefined;
  for (const [setBy, value] of candidates)
    if (value !== undefined && (best === undefined || value < best.value)) best = { value, setBy };
  return best;
};
/** The same where the first is always present, so there is always one. */
const tightest = (first: readonly [LimitLevel, number], ...rest: readonly Candidate[]): Limit =>
  smallest(first, ...rest) as Limit;

export const effectiveLimits = (
  loop: Pick<LoopFile, 'budget' | 'stop'>,
  project: ProjectLoopSettings,
  machine: MachineLoopCeiling,
): EffectiveLimits => ({
  runMinutes: tightest(['project', project.run.minutes ?? DEFAULT_RUN_MINUTES], ['loop', loop.budget.minutes]),
  runUsd: smallest(['project', project.run.usd], ['loop', loop.budget.usdPerRun]),
  loopUsdPerDay: smallest(
    ['machine', machine.usdPerDay],
    ['project', project.usdPerDay],
    ['project', project.perLoop.usdPerDay],
    ['loop', loop.budget.usdPerDay],
  ),
  loopRunsPerDay: tightest(
    ['machine', machine.runsPerDay],
    ['project', project.runsPerDay],
    ['project', project.perLoop.runsPerDay],
    ['loop', loop.budget.runsPerDay],
  ),
  maxRuns: tightest(['project', project.perLoop.maxRuns], ['loop', loop.stop.maxRuns]),
  loopConcurrent: tightest(['project', project.perLoop.concurrent], ['loop', loop.budget.concurrent]),
  haltAfter: tightest(['project', project.haltAfter], ['loop', loop.stop.haltAfter]),
  projectConcurrentRuns: tightest(['machine', machine.concurrentRuns], ['project', project.concurrentRuns]),
  projectUsdPerDay: smallest(['machine', machine.usdPerDay], ['project', project.usdPerDay]),
  projectRunsPerDay: tightest(['machine', machine.runsPerDay], ['project', project.runsPerDay]),
  machineConcurrentRuns: { value: machine.concurrentRuns, setBy: 'machine' },
  machineUsdPerDay: smallest(['machine', machine.usdPerDay]),
  machineRunsPerDay: { value: machine.runsPerDay, setBy: 'machine' },
  // (project-wide values are optional: absent, only the machine ceiling holds)
  startsPerMinute: tightest(['machine', machine.startsPerMinute]),
  queueMax: tightest(['machine', machine.queueMax]),
  selfHalt: tightest(['project', project.selfHalt]),
});
