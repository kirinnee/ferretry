/** The words of a loop's page (`views/loop-screen.tsx`): what its state, its trigger and each of its runs mean to a person. */
import type { LoopRow, ReasonClass, RunRow } from '@ferretry/plugin-loops/contract';

const STATE = {
  off: { word: 'Off', tone: undefined },
  on: { word: 'On', tone: 'ok' },
  paused: { word: 'Paused', tone: 'warn' },
  halted: { word: 'Stopped by itself', tone: 'err' },
  done: { word: 'Done', tone: 'ok' },
} as const satisfies Record<LoopRow['state'], { readonly word: string; readonly tone: string | undefined }>;
export const loopState = (state: LoopRow['state']): { readonly word: string; readonly tone: string | undefined } =>
  STATE[state];

const REASON: Record<ReasonClass, string> = {
  timeout: 'it took too long',
  'no-report': 'its ferret said nothing at the end',
  'start-failed': 'its ferret did not start',
  'dead-worker': 'its ferret never began',
  budget: 'the budget was used up',
  limit: 'the login had no quota left',
  superseded: 'a newer run took its place',
  'queue-overflow': 'too many runs were waiting',
  'stop-rule': 'the loop had reached its end',
  'loop-off': 'the loop was switched off',
  blocked: 'something was in its way',
  error: 'something went wrong',
};

/** Why a loop stopped by itself; nothing for one that did not. */
export const haltedWhy = (loop: Pick<LoopRow, 'state' | 'failClass' | 'failStreak'>): string | undefined =>
  loop.state !== 'halted' || loop.failClass === null
    ? undefined
    : `The last ${loop.failStreak === 1 ? 'run' : `${loop.failStreak} runs`} failed: ${REASON[loop.failClass]}.`;

/** When it runs. A timer is five fields only a program reads, so they are shown as they were written and the next time is said beside them. */
export function loopTrigger({ on, tz }: Pick<LoopRow['definition'], 'on' | 'tz'>): string {
  if ('every' in on) return `By the clock (${on.every}${tz === undefined ? '' : `, ${tz}`})`;
  if ('event' in on) return `When ${on.event} happens`;
  if ('after' in on) return `${on.after} after the run before`;
  return 'When somebody starts it';
}

const OUTCOME: Record<NonNullable<RunRow['outcome']>, string> = {
  changed: 'Changed something',
  nothing: 'Nothing to do',
  blocked: 'Blocked',
  'needs-owner': 'Needs you',
  done: 'Reached the goal',
  'no-report': 'No report',
};
const RUN: Record<RunRow['state'], string> = {
  queued: 'Waiting',
  starting: 'Starting',
  running: 'Running',
  done: 'Finished',
  failed: 'Failed',
  skipped: 'Skipped',
  stopped: 'Stopped',
};

/** One run in a few words: how it ended, and why when it did not do its work. */
export function runWords(run: Pick<RunRow, 'state' | 'outcome' | 'reasonClass'>): string {
  const how = run.state === 'done' && run.outcome !== null ? OUTCOME[run.outcome] : RUN[run.state];
  return run.reasonClass === null ? how : `${how}: ${REASON[run.reasonClass]}`;
}
export const runTone = ({ state, outcome }: Pick<RunRow, 'state' | 'outcome'>): string | undefined =>
  state === 'failed'
    ? 'err'
    : outcome === 'blocked' || outcome === 'needs-owner'
      ? 'warn'
      : state === 'done'
        ? 'ok'
        : undefined;
