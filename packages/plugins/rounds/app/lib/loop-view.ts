/** The words of a loop's page (`views/loop-screen.tsx`): what its state, its trigger and each of its runs mean to a person. */
import { viewerZoneLabel, viewerZoneName } from '@ferretry/app';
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

/** How the list stands: what is on or stopped by itself first, then the newest first. The daemon gives them oldest first. */
export const loopOrder = <Row extends Pick<LoopRow, 'id' | 'state'>>(rows: readonly Row[]): readonly Row[] => {
  const calls = ({ state }: Row): number => (state === 'on' || state === 'halted' ? 0 : 1);
  return [...rows].sort((a, b) => calls(a) - calls(b) || Number(b.id.slice(1)) - Number(a.id.slice(1)));
};

/** Why a loop stopped by itself; nothing for one that did not. */
export const haltedWhy = (loop: Pick<LoopRow, 'state' | 'failClass' | 'failStreak'>): string | undefined =>
  loop.state !== 'halted' || loop.failClass === null
    ? undefined
    : `The last ${loop.failStreak === 1 ? 'run' : `${loop.failStreak} runs`} failed: ${REASON[loop.failClass]}.`;

const DAYS: Readonly<Record<string, string>> = {
  '*': 'Every day',
  '1-5': 'Monday to Friday',
  '0': 'Every Sunday',
  '1': 'Every Monday',
  '2': 'Every Tuesday',
  '3': 'Every Wednesday',
  '4': 'Every Thursday',
  '5': 'Every Friday',
  '6': 'Every Saturday',
};
const isNumber = (field: string | undefined): field is string => /^\d{1,2}$/u.test(field ?? '');

/** A timer's five fields in words, for the ones people write; any other as it was written, with the next time beside it. */
function clockWords(timer: string, zone: string): string {
  const [minute, hour, date, month, day = ''] = timer.trim().split(/\s+/u);
  const written = `By the clock (${timer}${zone === '' ? '' : `, ${zone}`})`;
  if (date !== '*' || month !== '*') return written;
  const step = /^\*\/(\d{1,2})$/u.exec(minute ?? '')?.[1];
  if (step !== undefined && hour === '*' && day === '*') return `Every ${step} minutes`;
  if (!isNumber(minute)) return written;
  if (hour === '*' && day === '*') return `Every hour, at :${minute.padStart(2, '0')}`;
  const days = DAYS[day];
  if (days === undefined || !isNumber(hour)) return written;
  const at = new Date(2000, 0, 1, Number(hour), Number(minute));
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${days} at ${time}${zone === '' ? '' : ` ${zone}`}`;
}

/** When it runs. `here` is the reader's own time zone: another one is named, in short ("9:00 AM PST"). */
export function loopTrigger(
  { on, tz }: Pick<LoopRow['definition'], 'on' | 'tz'>,
  here: string = viewerZoneName(),
): string {
  if ('every' in on)
    return clockWords(
      on.every,
      tz === undefined || tz === here ? '' : viewerZoneLabel({ locale: 'en-US', timeZone: tz }),
    );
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

/** One run in a word or two: how it stands or ended. */
export const runWords = ({ state, outcome }: Pick<RunRow, 'state' | 'outcome'>): string =>
  state === 'done' && outcome !== null ? OUTCOME[outcome] : RUN[state];

/** Why a run did not do its work, as a sentence; nothing for one that did. */
export function runWhy({ reasonClass }: Pick<RunRow, 'reasonClass'>): string | undefined {
  if (reasonClass === null) return undefined;
  const why = REASON[reasonClass];
  return `${why.charAt(0).toUpperCase()}${why.slice(1)}.`;
}
export const runTone = ({ state, outcome }: Pick<RunRow, 'state' | 'outcome'>): string | undefined =>
  state === 'failed'
    ? 'err'
    : outcome === 'blocked' || outcome === 'needs-owner'
      ? 'warn'
      : state === 'done'
        ? 'ok'
        : undefined;
