/**
 * ONE WATCH, ONE STEP: the pure half of the timer. `plan` says what to do about a watch now; `settle` folds a finished check
 * into the counter and says whether to wake. Both CALL Part D's rules (`dueTick`, `nextRunAt`, `decideWatch`, `recordCheck`,
 * `wakeLine`) and add only the ORDER those rules do not know (D1-D5, D8, D9):
 *
 *  - `stoppedAt` is read BEFORE anything is due (a stopped watch is never due);
 *  - the tick passed to `recordCheck` is always `dueTick`'s own value, never the check's finish time;
 *  - a tick the counter already holds is not run again (a retried step is a no-op);
 *  - a check counts for the tick it started on only if the probe finished within its own timeout (plus the kill grace);
 *  - "probe broken" wakes once per episode: the flag is set by the first, cleared by the next good check.
 */
import { epochMs, type Instant } from '@ferretry/std';
import {
  type Decision,
  decideWatch,
  dueTick,
  isRepeat,
  nextRunAt,
  type Observation,
  REPEAT_MARK,
  reasonKey,
  recordCheck,
  type TimeFormatter,
  type WatchSpec,
  type WatchStats,
  wakeLine,
} from '../../../contract/index.ts';
import type { Verdicts } from './filters.ts';
import { KILL_GRACE_MS } from './probes.ts';

export type Plan =
  | { readonly kind: 'idle' }
  /** The window is over: the watch is `ended` and nothing runs. */
  | { readonly kind: 'end' }
  | { readonly kind: 'run'; readonly tick: Instant };

export const plan = (spec: WatchSpec, stats: WatchStats, now: Instant): Plan => {
  // D1: a stop is read before `due`. Part D's own `dueTick` knows nothing of `stoppedAt`.
  if (stats.stoppedAt !== undefined) return { kind: 'idle' };
  if (nextRunAt(spec, stats, now) === null) return { kind: 'end' };
  const tick = dueTick(spec, stats, now);
  if (tick === null) return { kind: 'idle' };
  if (stats.lastTickAt !== undefined && epochMs(tick) <= epochMs(stats.lastTickAt)) return { kind: 'idle' };
  return { kind: 'run', tick };
};

/** Whether a finished probe counts for its tick: it took no longer than its timeout (and the kill's grace). */
export const countsForTick = (spec: WatchSpec, startedAtMs: number, finishedAtMs: number): boolean =>
  finishedAtMs - startedAtMs <= spec.probe.timeoutSec * 1000 + KILL_GRACE_MS;

export interface Settled {
  readonly stats: WatchStats;
  readonly decision: Decision;
  /** Outcome as recorded (a repeat "broken" report counts as a wake: it must never read as quiet). */
  readonly outcome: 'quiet' | 'wake';
  /** The sentence to send the lead, or `undefined` when this check wakes nobody. */
  readonly wake: string | undefined;
  /** The reason the ferret was last told, after this check: unchanged by a repeat, cleared by a quiet check, set by a new wake. */
  readonly reported: string | undefined;
  readonly brokenReported: boolean;
  /** What the Log says (a code and Part D's detail: never probe text). */
  readonly reason: string;
}

export interface SettleInput {
  readonly spec: WatchSpec;
  readonly stats: WatchStats;
  /** The reason last said to the ferret (`undefined` after a quiet check): the same thing again is not said twice. */
  readonly reported?: string | undefined;
  readonly brokenReported: boolean;
  readonly observation: Observation;
  readonly tick: Instant;
  readonly brokenAfter: number;
  readonly format: TimeFormatter;
  /** What the decision API and the cheap model said (E13); absent is doubt. Part D's chain decides how far each is believed. */
  readonly verdicts?: Verdicts;
}

export const settle = (input: SettleInput): Settled => {
  const { spec, stats, observation } = input;
  // D5: the threshold is a whole number from 1, whatever the config said.
  const brokenAfter = Number.isInteger(input.brokenAfter) && input.brokenAfter >= 1 ? input.brokenAfter : 3;
  // A verdict the watch did not switch on, or a doubtful one, is ignored by Part D's chain: doubt wakes.
  const decision = decideWatch(spec, observation, stats, input.verdicts?.api, input.verdicts?.model, brokenAfter);
  const broken = decision.reason.code === 'probe-broken';
  // The same thing is said once: a broken probe already reported, or the very reason last said (a `changed` hit never repeats).
  const repeat = (broken && input.brokenReported) || isRepeat(decision, input.reported);
  const stillBroken = observation.status === 'ok' ? false : input.brokenReported || broken;
  const outcome = decision.outcome;
  const line = outcome === 'wake' && !repeat ? wakeLine(stats, observation, decision, input.format) : undefined;
  return {
    // D8: the tick passed is `dueTick`'s, so the grid never skips.
    stats: recordCheck(stats, observation, outcome, input.tick),
    decision,
    outcome,
    wake: line,
    brokenReported: stillBroken,
    reported: outcome === 'quiet' ? undefined : repeat ? input.reported : reasonKey(decision),
    reason: `${reasonKey(decision)}${repeat ? REPEAT_MARK : ''}`,
  };
};
