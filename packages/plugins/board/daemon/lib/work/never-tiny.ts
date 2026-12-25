/**
 * SIGN-IN, MONEY, STORED DATA AND GOING LIVE ARE NEVER TINY AND ALWAYS REVIEWED (docs/board.md "Never tiny"). A ferret sizes its own
 * task; a wish that speaks of one of them is not its to call tiny, low risk or without a loop. The owner's own "no loop" wins here too:
 * the plan item then says that nobody else looks. The words are `never-small.ts`; this module says whose words are read, and what a
 * refused ferret reads.
 */
import { formatTaskRef, type Task, type TriageRecord } from '../../../contract/index.ts';
import { neverTinyIn } from './never-small.ts';
import { isHisAsk } from './triage-first.ts';

type Wish = Pick<Task, 'title' | 'ask' | 'askedBy'>;

/** What the task speaks of: its title, and its ask when the owner said it (a brief one ferret wrote for another names much it does not touch). */
export const neverTiny = (task: Wish): ReturnType<typeof neverTinyIn> =>
  neverTinyIn(task.title) ?? (isHisAsk(task) ? neverTinyIn(task.ask.text) : undefined);

/** The one sentence a refused triage or loop answer shows, with the command to run; `undefined` when nothing is refused. */
export const neverTinyRefusal = (
  task: Wish & Pick<Task, 'id'>,
  record: Pick<TriageRecord, 'kind' | 'size' | 'risk' | 'emergency'>,
  /** Whether loop or no loop is asked at all (Loops is live). */
  loops: boolean,
): string | undefined => {
  // In an emergency the harm is stopped first; it is never quick, so its plan comes to the owner as ever.
  if (record.emergency || record.kind !== 'make' || (record.size !== 'tiny' && record.risk.level !== 'low'))
    return undefined;
  const found = neverTiny(task);
  if (found === undefined) return undefined;
  const size = record.size === 'tiny' ? 'small' : record.size;
  const risk = record.risk.level === 'low' ? 'medium' : record.risk.level;
  const loop = loops ? ' --loop yes --loop-why "<one line>"' : '';
  const his = loops ? `; only if the owner said no loop: \`--loop no --loop-said "<the owner's own words>"\`` : '';
  return `${formatTaskRef(task)} speaks of ${found.what} ("${found.words}"), which is never tiny or low risk and always reviewed, so run \`fy task triage ${task.id} --kind make --size ${size} --risk ${risk}${loop}\` (raise no item yourself: if its plan needs the owner's yes, the Board asks${his}).`;
};

/** Why a ferret's own "no loop" does not count for such a task. */
export const neverTinyNoLoop = (task: Wish & Pick<Task, 'id'>): string | undefined => {
  const found = neverTiny(task);
  return found === undefined
    ? undefined
    : `${formatTaskRef(task)} speaks of ${found.what} ("${found.words}"), which is always reviewed: answer loop yes, or bring the owner's own words for no loop (--said on \`fy task loop\`, --loop-said on \`fy task triage\`)`;
};

/** What the plan item adds to "Loop: no.": the owner decides it, and reads what nobody else looks at. */
export const nobodyLooks = (task: Wish): string => {
  const found = neverTiny(task);
  return found === undefined ? '' : ` It is about ${found.what}, and nobody else looks at it.`;
};
