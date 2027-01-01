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
 *  - one thing that happened wakes ONCE, however many checks still see it ({@link sameThing}), and once an hour while it comes and goes ({@link comesAndGoes}).
 */
import { epochMs, type Instant } from '@ferretry/std';
import {
  type Decision,
  decideWatch,
  dueTick,
  nextRunAt,
  type Observation,
  recordCheck,
  type TimeFormatter,
  type WatchCheckRow,
  type WatchSpec,
  type WatchStats,
  wakeLine,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { CHANGED } from '../../../contract/watch/rules.ts';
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

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How a Log line that found something ends, so the Log says which checks sent a message. Only a line that ENDS in {@link TOLD} or
 * {@link TOLD_HEARD} was a message.
 */
export const TOLD = ' (told)';
/** The lead heard and cured it (`fy watch heard`): the next finding is new ({@link sameThing}), and the message was sent. */
const TOLD_HEARD = ' (told, heard)';
/** Its message went out as one with a later one: it was none of its own. */
export const FOLDED = ' (told with a later one)';
/** The lead must know that silence does not mean it is over, and how to hear of it at once after a cure. */
const once = (task: string): string =>
  `While the checks find only this, you hear of it once a day; if it comes and goes, once an hour. Cured? \`${SHOWN_COMMANDS.watchHeard(task)}\`: then you hear at once if it comes back.`;
/** A check that could not say: the lead is told what to do, for only another rule ends it. */
const cannotSay = (spec: WatchSpec): string =>
  spec.decisionApi || spec.modelFilter
    ? 'No rule of this watch could judge this answer, and the model it asks gave no clear word. If that goes on, start the watch again with a rule that fits.'
    : 'No rule of this watch could judge this answer: start the watch again with a rule that fits, or let the check print less.';
/** The API or the model says "wake" in the same words each time, so it is no finding that can be told apart from the last. */
const modelSays = (task: string): string =>
  `While it says so, you hear of it once an hour at most. Cured? \`${SHOWN_COMMANDS.watchHeard(task)}\`: then you hear the next one at once.`;
const isModelWake = ({ code }: Decision['reason']): boolean => code === 'api-wake' || code === 'model-wake';
const SEEN = ' (already reported)';
/** Heard, on a line that was no message. */
const HEARD = ' (heard)';
const without = (reason: string, ends: readonly string[]): string => {
  const end = ends.find(each => reason.endsWith(each));
  return end === undefined ? reason : reason.slice(0, -end.length);
};
/** The Log line of the last check, once its lead said "I cured it". A message stays a message: hearing it never gives another one. */
export const heardReason = (reason: string): string => {
  if (reason.endsWith(TOLD_HEARD) || reason.endsWith(HEARD)) return reason;
  const quietly = [SEEN, FOLDED].some(end => reason.endsWith(end));
  return `${without(reason, [SEEN, FOLDED, TOLD])}${quietly ? HEARD : TOLD_HEARD}`;
};
/** One line of the Log, as the rules for what is told read it. */
type LogLine = Pick<WatchCheckRow, 'tickAt' | 'reason'>;
const HOUR_MS = 60 * 60 * 1000;
/** Which finding a Log line is about: how often a broken probe failed in a row makes no new one. */
const findingOf = (reason: string): string =>
  reason.startsWith('probe-broken: ') ? 'probe-broken' : without(reason, [SEEN, FOLDED, TOLD, TOLD_HEARD, HEARD]);
const timesSaid = (times: number): string => (times === 1 ? 'once' : `${String(times)} times`);
/** What the lead is told of a finding that came back. */
const cameBack = (times: number): string => ` It came back ${timesSaid(times)} since you were last told of it.`;

const reasonOf = ({ reason }: Decision): string => `${reason.code}: ${reason.detail}`.slice(0, 300 - FOLDED.length);

/**
 * Whether this check only sees again what the check before already told: that one woke the lead too (no quiet run stands between them) for the same rules,
 * and with the same finding (the rule that was passed, the exit code). The message says no word of what the probe answered, so another line in it (the time a test run
 * took) makes no new thing; only a watch for what CHANGED compares the whole answer. Nothing was told yet while a wake is still owed
 * (the lead was away): each finding is kept, and the lead gets them as one message. A thing that goes on is told again once a day.
 */
const sameThing = (
  {
    spec,
    stats,
    observation,
    tick,
    owed,
    log,
  }: Pick<SettleInput, 'spec' | 'stats' | 'observation' | 'tick' | 'owed' | 'log'>,
  decision: Decision,
): boolean => {
  const last = log?.[0]?.reason;
  if (owed === true || last === undefined || without(last, [SEEN, FOLDED, TOLD]) !== reasonOf(decision)) return false;
  const { code } = decision.reason;
  if ((code !== 'rule-hit' && code !== 'doubt') || stats.checks === 0 || stats.quietRun > 0 || stats.failuresInARow > 0)
    return false;
  const day = (at: Instant): number => Math.floor((epochMs(at) - epochMs(stats.startedAt)) / DAY_MS);
  if (stats.lastTickAt === undefined || day(tick) > day(stats.lastTickAt)) return false;
  // A check that cannot say has nothing to compare: it is the same thing until a rule can read the answer.
  if (code === 'doubt' || !spec.rules.some(rule => rule.kind === 'changed')) return true;
  return observation.fingerprint !== undefined && observation.fingerprint === stats.lastFingerprint;
};

/**
 * A finding that was told and then CAME BACK (a good check or another finding stood between): `hush` while the hour since it was told runs, then the times it
 * came back. A lead that said "heard" since then works on it and wants to know: told at once. Never told, or never away: `undefined`, and the other rules say.
 * An answer that CHANGED is new each time. What the API or the model says is at most one message an hour also when it says so at every check.
 */
const comesAndGoes = (
  log: readonly LogLine[],
  decision: Decision,
  tick: Instant,
): { readonly hush: boolean; readonly said: string } | undefined => {
  const { code, detail } = decision.reason;
  if (code === 'rule-hit' && detail.includes(CHANGED)) return undefined;
  const model = isModelWake(decision.reason);
  const finding = findingOf(reasonOf(decision));
  let times = 0;
  let away = false;
  for (const { reason, tickAt } of log) {
    if (reason.endsWith(HEARD) || reason.endsWith(TOLD_HEARD)) return undefined;
    if (findingOf(reason) !== finding) {
      away = true;
      continue;
    }
    const told = reason.endsWith(TOLD) || reason.endsWith(FOLDED);
    if (model ? !told : away) times += 1;
    away = false;
    if (!told) continue;
    const hush = epochMs(tick) - epochMs(tickAt) < HOUR_MS;
    if (!model) return times === 0 ? undefined : { hush, said: cameBack(times) };
    return { hush, said: times === 0 ? '' : ` It said so ${timesSaid(times)} more since you were last told.` };
  }
  return undefined;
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
  /** The Log, newest first: what was told, when, and what the lead heard is read from it. */
  readonly log?: readonly LogLine[];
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
  // While a wake is owed nothing was told yet: each finding is kept, and the lead gets them as one message.
  const back = input.owed === true ? undefined : comesAndGoes(input.log ?? [], decision, input.tick);
  const repeat = (broken && input.brokenReported) || (back === undefined ? sameThing(input, decision) : back.hush);
  const outcome = decision.outcome;
  const stillBroken = observation.status === 'ok' ? false : input.brokenReported || (broken && !repeat);
  const told = `${wakeLine(stats, observation, decision, input.format)}${back === undefined ? '' : back.said}`;
  const { code } = decision.reason;
  const after =
    code === 'rule-hit'
      ? [once(input.task)]
      : code === 'doubt'
        ? [cannotSay(spec), once(input.task)]
        : isModelWake(decision.reason)
          ? [modelSays(input.task)]
          : [];
  const line = outcome !== 'wake' || repeat ? undefined : [told, ...after].join(' ');
  return {
    // D8: the tick passed is `dueTick`'s, so the grid never skips.
    stats: recordCheck(stats, observation, outcome, input.tick),
    decision,
    outcome,
    wake: line,
    brokenReported: stillBroken,
    reason: `${reasonOf(decision)}${outcome !== 'wake' ? '' : repeat ? SEEN : TOLD}`,
  };
};
