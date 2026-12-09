/**
 * WHAT `next()` READS AND WHAT IT ANSWERS. The runner's effectful shell builds a `RunnerState` snapshot from `loops.sqlite`, the
 * config files and a few ports, hands it to the pure `next()` (`next.ts`) and applies the `Decision`s it gets back. Everything
 * the rules need is IN the snapshot (the time included), so every rule is unit tested without a clock, a worker or a ferret.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type {
  EffectiveLimits,
  LoopFile,
  LoopId,
  LoopState,
  ReasonClass,
  RunOutcome,
  RunState,
} from '../../contract/index.ts';
import type { Usage } from './admit.ts';

/** A run as the rules see it. Instants are epoch milliseconds. */
export interface RunView {
  readonly runId: string;
  readonly seq: number;
  readonly loopId: LoopId;
  readonly project: string;
  readonly triggerKey: string;
  readonly round: number;
  readonly attempt: number;
  readonly state: RunState;
  readonly ferret: FerretId | null;
  readonly startedAt: number | null;
  readonly deadlineAt: number | null;
  readonly endedAt: number | null;
  readonly outcome: RunOutcome | null;
  readonly reasonClass: ReasonClass | null;
  /** What the runner already decided about this run: `retried`, or `halted` (the halt it caused). `null`: nothing yet. */
  readonly mark: 'retried' | 'halted' | null;
}

/** A live run, with what the shell found out about its ferret this tick. */
export interface LiveRun extends RunView {
  /** The run's ferret has ended (stopped or gone). Unknown reads as `false`: a doubt never ends a run. */
  readonly ferretEnded: boolean;
}

type Gate = { readonly open: true } | { readonly open: false; readonly reason: string };

export interface LoopView {
  readonly id: LoopId;
  readonly slug: string;
  readonly project: string;
  readonly state: LoopState;
  /** The armed next cron slot, or `null` when none is armed yet. */
  readonly nextAt: number | null;
  readonly file: LoopFile;
  /** The zone the loop's cron is read in: its own `tz`, else the machine's. */
  readonly zone: string;
  readonly limits: EffectiveLimits;
  /** The halt row and the two files' standing, from L1's `startGate`. */
  readonly gate: Gate;
  /** The runtime's login is under its quota floor until this instant (a run waits, queued, spending no round). */
  readonly parkedUntil: number | null;
  readonly usage: Usage;
  /** Queued runs, oldest first. */
  readonly queued: readonly RunView[];
  readonly live: readonly LiveRun[];
  /**
   * The newest run of each trigger key that has no later round, ended within a day: what a continuing loop looks at to decide a
   * next round. Empty for a cron loop (a slot is never continued).
   */
  readonly heads: readonly RunView[];
  /** Runs that ended `dead-worker` and have no later attempt yet. */
  readonly deadHeads: readonly RunView[];
  /** How many of the loop's most recent finished runs in a row ended `dead-worker`. */
  readonly deadStreak: number;
  /** The reason key of the loop's last journal row (§14 rule 6: a refusal is journalled only when this changes). */
  readonly lastReasonKey: string | null;
}

export interface RunnerState {
  readonly now: number;
  readonly loops: readonly LoopView[];
  /** What each project has used (every loop of it). */
  readonly projects: ReadonlyMap<string, Usage>;
  readonly machine: Usage;
  readonly startsLastMinute: number;
  /** The Usage plugin answered when last asked. Unknown spend is counted at the run budget either way. */
  readonly usageUp: boolean;
  /** The machine-wide journal memory (Usage up/down). */
  readonly lastMachineReasonKey: string | null;
  /** The crash-loop breaker: nothing starts before this instant. `0` when it is not holding. */
  readonly holdUntil: number;
}

export type Decision =
  /** A new queued run (or, with `skip`, a refused one recorded as `skipped`). A unique-key conflict is a no-op: the key was already recorded. */
  | {
      readonly kind: 'enqueue';
      readonly loopId: LoopId;
      readonly project: string;
      readonly triggerKey: string;
      readonly round: number;
      readonly skip?: { readonly reasonClass: ReasonClass; readonly text: string };
    }
  | { readonly kind: 'supersede'; readonly runId: string }
  | { readonly kind: 'skip'; readonly runId: string; readonly reasonClass: ReasonClass; readonly text: string }
  | { readonly kind: 'start'; readonly runId: string }
  /** The run's start failed or its ferret ended with nothing done: queue attempt+1 of the same round (a round is NOT spent). */
  | { readonly kind: 'retry'; readonly run: RunView }
  | {
      readonly kind: 'halt';
      readonly loopId: LoopId;
      readonly runId: string;
      readonly reasonClass: ReasonClass;
      readonly raiseKey: string;
      readonly text: string;
    }
  /** The run's deadline passed: stop its ferret (polite, then now) and end it `no-report`. */
  | { readonly kind: 'expire'; readonly runId: string }
  /** The run's ferret ended on its own: `dead-worker` when it did nothing, else `no-report`. */
  | { readonly kind: 'ended'; readonly runId: string; readonly deadWorker: boolean }
  | { readonly kind: 'arm'; readonly loopId: LoopId; readonly nextAt: number | null }
  | { readonly kind: 'note'; readonly loopId: LoopId | null; readonly reasonKey: string; readonly text: string }
  | { readonly kind: 'raise'; readonly raiseKey: string; readonly loopId: LoopId | null; readonly text: string }
  /** The earliest instant the runner must look again. */
  | { readonly kind: 'wake'; readonly at: number };
