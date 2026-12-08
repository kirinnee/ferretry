/**
 * THE EFFECTIVE LIMIT (PLAN §14b): for every value, the tightest of the loop file, the project's settings and the machine
 * ceiling, and WHICH level set it, so a refused run can say "your project's $3 a run" rather than "a limit". Pure: it reads
 * three parsed documents and nothing else. A loop file only tightens, so a loop value larger than its project's is ignored.
 * On a tie the OUTERMOST level is named (machine, then project): it is the one that must move for the limit to loosen.
 */
import type { MachineLoopCeiling, ProjectLoopSettings } from './limits.ts';
import type { LoopFile } from './loop-file.ts';

export type LimitLevel = 'loop' | 'project' | 'machine';

export interface Limit {
  readonly value: number;
  readonly setBy: LimitLevel;
}

/** What the runner enforces for one loop. Every field always has a value (a loop with no budget still has minutes). */
export interface EffectiveLimits {
  /** `deadline_at = now + runMinutes`. */
  readonly runMinutes: Limit;
  readonly runUsd: Limit;
  readonly loopUsdPerDay: Limit;
  readonly loopRunsPerDay: Limit;
  /** Rounds per trigger key. */
  readonly maxRuns: Limit;
  /** Runs of this loop alive at once. */
  readonly loopConcurrent: Limit;
  readonly haltAfter: Limit;
  /** This project's runs alive at once. */
  readonly projectConcurrentRuns: Limit;
  readonly projectUsdPerDay: Limit;
  readonly projectRunsPerDay: Limit;
  readonly startsPerMinute: Limit;
  readonly queueMax: Limit;
  readonly selfHalt: Limit;
}

type Candidate = readonly [LimitLevel, number | undefined];

/**
 * The smallest present candidate. `first` is always present (so the result is total) and the candidates are listed
 * OUTERMOST first, so a tie names the outermost level.
 */
const tightest = (first: readonly [LimitLevel, number], ...rest: readonly Candidate[]): Limit => {
  let best: Limit = { value: first[1], setBy: first[0] };
  for (const [setBy, value] of rest) if (value !== undefined && value < best.value) best = { value, setBy };
  return best;
};

export const effectiveLimits = (
  loop: Pick<LoopFile, 'budget' | 'stop'>,
  project: ProjectLoopSettings,
  machine: MachineLoopCeiling,
): EffectiveLimits => ({
  runMinutes: tightest(['project', project.run.minutes], ['loop', loop.budget.minutes]),
  runUsd: tightest(['project', project.run.usd], ['loop', loop.budget.usdPerRun]),
  loopUsdPerDay: tightest(['project', project.perLoop.usdPerDay], ['loop', loop.budget.usdPerDay]),
  loopRunsPerDay: tightest(['project', project.perLoop.runsPerDay], ['loop', loop.budget.runsPerDay]),
  maxRuns: tightest(['project', project.perLoop.maxRuns], ['loop', loop.stop.maxRuns]),
  loopConcurrent: tightest(['project', project.perLoop.concurrent], ['loop', loop.budget.concurrent]),
  haltAfter: tightest(['project', project.haltAfter], ['loop', loop.stop.haltAfter]),
  projectConcurrentRuns: tightest(['machine', machine.concurrentRuns], ['project', project.concurrentRuns]),
  projectUsdPerDay: tightest(['machine', machine.usdPerDay], ['project', project.usdPerDay]),
  projectRunsPerDay: tightest(['machine', machine.runsPerDay], ['project', project.runsPerDay]),
  // (project-wide values are optional: absent, only the machine ceiling holds)
  startsPerMinute: tightest(['machine', machine.startsPerMinute]),
  queueMax: tightest(['machine', machine.queueMax]),
  selfHalt: tightest(['project', project.selfHalt]),
});
