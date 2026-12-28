/**
 * ONE WATCH, ONE STEP: the pure half of the timer. `plan` says what to do about a watch now; `settle` folds a finished check
 * into the counter and says whether to wake. Both CALL Part D's rules (`dueTick`, `nextRunAt`, `decideWatch`, `recordCheck`,
 * `wakeLine`) and add only the ORDER those rules do not know (D1-D5, D8, D9):
 *
 *  - `stoppedAt` is read BEFORE anything is due (a stopped watch is never due);
 *  - the tick passed to `recordCheck` is always `dueTick`'s own value, never the check's finish time;
 *  - a tick the counter already holds is not run again (a retried step is a no-op);
 *  - a check counts for the tick it started on only if the probe finished within its own timeout (plus the kill grace);
 *  - "probe broken" wakes once per episode: the flag is set by the first, cleared by the next good check;
 *  - one thing that happened wakes ONCE, however many checks still see it ({@link sameThing}).
 */
import { epochMs, type Instant } from '@ferretry/std';
import {
  type Decision,
  decideWatch,
  dueTick,
  MAX_WATCH_MESSAGES,
  nextRunAt,
  type Observation,
  recordCheck,
  type TimeFormatter,
  type WatchSpec,
  type WatchStats,
  wakeLine,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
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
  readonly brokenReported: boolean;
  /** What the Log says (a code and Part D's detail: never probe text). */
  readonly reason: string;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How a Log line that found something ends, so that the messages of a day can be counted from the lines alone. Only a line that ENDS in {@link TOLD} or
 * {@link TOLD_HEARD} was a message.
 */
export const TOLD = ' (told)';
/** The lead heard and cured it (`fy watch heard`): the next finding is new ({@link sameThing}), but the message was sent and counts. */
export const TOLD_HEARD = ' (told, heard)';
/** Found, and kept without a message: the messages of today are used up. */
export const HELD = ' (waits in the Log)';
/** Its message went out as one with a later one: it was none of its own. */
export const FOLDED = ' (told with a later one)';
/** The lead must know that silence does not mean it is over, and how to hear of it at once after a cure. */
export const once = (task: string): string =>
  `While the checks find only this, you hear of it once a day. Cured? \`${SHOWN_COMMANDS.watchHeard(task)}\`: then you hear at once if it comes back.`;
const SEEN = ' (already reported)';
/** Heard, on a line that was no message. */
const HEARD = ' (heard)';
const without = (reason: string, ends: readonly string[]): string => {
  const end = ends.find(each => reason.endsWith(each));
  return end === undefined ? reason : reason.slice(0, -end.length);
};
/** The Log line of the last check, once its lead said "I cured it". A message stays a message: hearing it never gives another one. */
export const heardReason = (reason: string): string => {
  if (reason.endsWith(TOLD_HEARD) || reason.endsWith(HEARD) || reason.endsWith(HELD)) return reason;
  const quietly = [SEEN, FOLDED].some(end => reason.endsWith(end));
  return `${without(reason, [SEEN, FOLDED, TOLD])}${quietly ? HEARD : TOLD_HEARD}`;
};
const reasonOf = ({ reason }: Decision): string => `${reason.code}: ${reason.detail}`.slice(0, 300 - FOLDED.length);

/**
 * Whether this check only sees again what the check before already told: that one woke the lead too (no quiet run stands between them) for the same rules,
 * and a number is still past its limit, or the probe answered word for word the same. A probe that answers something else (another run that failed in another way,
 * a new line in a log) is a new thing. What cannot be compared is new: a wake too many costs little. Nothing was told yet while a wake is still owed
 * (the lead was away): each finding is kept, and the lead gets them as one message. A thing that goes on is told again once a day.
 */
const sameThing = (
  {
    spec,
    stats,
    observation,
    tick,
    owed,
    last,
  }: Pick<SettleInput, 'spec' | 'stats' | 'observation' | 'tick' | 'owed' | 'last'>,
  decision: Decision,
): boolean => {
  if (owed === true || last === undefined || without(last, [SEEN, FOLDED, TOLD]) !== reasonOf(decision)) return false;
  if (decision.reason.code !== 'rule-hit' || stats.checks === 0 || stats.quietRun > 0 || stats.failuresInARow > 0)
    return false;
  const day = (at: Instant): number => Math.floor((epochMs(at) - epochMs(stats.startedAt)) / DAY_MS);
  if (stats.lastTickAt === undefined || day(tick) > day(stats.lastTickAt)) return false;
  if (observation.fingerprint !== undefined && observation.fingerprint === stats.lastFingerprint) return true;
  return spec.rules.every(rule => rule.kind === 'threshold');
};

export interface SettleInput {
  readonly task: string;
  readonly spec: WatchSpec;
  readonly stats: WatchStats;
  readonly brokenReported: boolean;
  readonly observation: Observation;
  readonly tick: Instant;
  readonly brokenAfter: number;
  /** A wake of this watch still waits to be sent. */
  readonly owed?: boolean;
  /** The messages this watch sent in the 24 hours before this check. */
  readonly told: number;
  /** What the Log says of the check before: the rules that hit then are read from it. */
  readonly last?: string | undefined;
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
  const repeat = (broken && input.brokenReported) || sameThing(input, decision);
  const outcome = decision.outcome;
  // The messages of a day are used up: it is kept in the Log, and a broken probe counts as not said yet.
  const held = outcome === 'wake' && !repeat && input.told >= MAX_WATCH_MESSAGES;
  const stillBroken = observation.status === 'ok' ? false : input.brokenReported || (broken && !held);
  const told = wakeLine(stats, observation, decision, input.format);
  const line =
    outcome !== 'wake' || repeat || held
      ? undefined
      : decision.reason.code === 'rule-hit'
        ? `${told} ${once(input.task)}`
        : told;
  return {
    // D8: the tick passed is `dueTick`'s, so the grid never skips.
    stats: recordCheck(stats, observation, outcome, input.tick),
    decision,
    outcome,
    wake: line,
    brokenReported: stillBroken,
    reason: `${reasonOf(decision)}${outcome !== 'wake' ? '' : repeat ? SEEN : held ? HELD : TOLD}`,
  };
};
