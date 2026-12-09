/** THE WORDS THE SCREENS USE: a trigger, a stop rule, a state, an outcome and a reason in plain sentences. No code reads these back. */
import type { LoopFile, LoopState, ReasonClass, RunOutcome, RunState } from '../../contract/index.ts';
import { clockWords, formatWhen } from './when.ts';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** A cron the screens can say in words (`m h * * dow` with a plain number or weekday range); `undefined` for the rest. */
const cronWords = (cron: string): string | undefined => {
  const [minute, hour, dom, month, dow] = cron.split(' ');
  if (dom !== '*' || month !== '*' || !/^\d{1,2}$/u.test(minute ?? '') || !/^\d{1,2}$/u.test(hour ?? ''))
    return undefined;
  const at = clockWords(Number(hour), Number(minute));
  if (dow === '*') return `Every day at ${at}`;
  if (dow === '1-5') return `Every weekday at ${at}`;
  if (/^[0-6]$/u.test(dow ?? '')) return `Every ${DAYS[Number(dow)] ?? ''} at ${at}`;
  return undefined;
};

const EVENTS: Readonly<Record<string, string>> = {
  'pr.opened': 'a pull request is opened',
  'ci.failed': 'CI fails on a pull request',
  'release.published': 'a release is published',
};

const UNITS: Readonly<Record<string, string>> = { s: 'second', m: 'minute', h: 'hour', d: 'day' };

/** How a loop starts, in a sentence. */
export const triggerWords = (on: LoopFile['on']): string => {
  if ('every' in on) return cronWords(on.every) ?? `On the schedule ${on.every}`;
  if ('event' in on) return `When ${EVENTS[on.event] ?? `the event ${on.event} arrives`}`;
  if ('after' in on) {
    const count = Number(on.after.slice(0, -1));
    const unit = UNITS[on.after.slice(-1)] ?? 'minute';
    return `${String(count)} ${unit}${count === 1 ? '' : 's'} after the last run ends`;
  }
  return 'Only when you press Run now';
};

/** The stop rule, one sentence per part; "Runs until you stop it" when it names none. */
export const stopWords = (stop: LoopFile['stop'], nowMs: number, zone: string): readonly string[] => {
  const lines: string[] = [];
  if (stop.until !== undefined) {
    lines.push(
      stop.until === 'outcome.done'
        ? 'Stops when a run reports it is done'
        : stop.until.startsWith('card.')
          ? `Stops when its task reaches ${stop.until.slice(5)}`
          : `Stops at ${formatWhen(stop.until, nowMs, zone)}`,
    );
  }
  if (stop.maxRuns !== undefined) lines.push(`At most ${String(stop.maxRuns)} rounds for one trigger`);
  if (stop.haltAfter !== undefined) lines.push(`Halts after ${String(stop.haltAfter)} runs in a row fail the same way`);
  return lines.length === 0 ? ['Runs until you stop it'] : lines;
};

export const STATE_WORDS: Readonly<Record<LoopState, string>> = {
  on: 'On',
  paused: 'Paused',
  halted: 'Halted',
  done: 'Done',
  off: 'Off',
};

export const RUN_STATE_WORDS: Readonly<Record<RunState, string>> = {
  queued: 'Waiting to start',
  starting: 'Starting',
  running: 'Running',
  done: 'Finished',
  failed: 'Failed',
  skipped: 'Skipped',
  stopped: 'Stopped',
};

export const OUTCOME_WORDS: Readonly<Record<RunOutcome, string>> = {
  changed: 'Changed something',
  nothing: 'Nothing to do',
  blocked: 'Blocked',
  'needs-owner': 'Needs you',
  done: 'Done',
  'no-report': 'No report',
};

export const REASON_WORDS: Readonly<Record<ReasonClass, string>> = {
  timeout: 'ran out of time',
  'no-report': 'ended without a report',
  'start-failed': 'could not start',
  'dead-worker': 'its worker died',
  budget: 'over its budget',
  limit: 'over a limit',
  superseded: 'replaced by a newer run',
  'queue-overflow': 'too many waiting',
  'stop-rule': 'stopped by its rule',
  'loop-off': 'the loop was off',
  blocked: 'blocked',
  error: 'failed',
};

/** Who set a limit, as the screen says it. */
export const LEVEL_WORDS = { loop: "this loop's", project: "your project's", machine: "the machine's" } as const;
