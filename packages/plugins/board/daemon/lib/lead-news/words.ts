/** The lines a lead reads, in one form: what happened, and the one command that is its own to run. Pure. */
import { formatTaskRef, type CardStage, livePrs, type Task } from '../../../contract/index.ts';
import { type NewHold, triageFirstSentence } from '../work/triage-first.ts';
import type { DoneStays } from '../work/lead-done.ts';
import { prStillOpen } from '../work/quick-path.ts';

type Named = Pick<Task, 'id'>;

const move = (task: Named, stage: CardStage): string => `fy task stage ${task.id} ${stage}`;

/** `&F12 merged (next: fy task stage F12 built).` `how`: what is no plain merge about it; `first`: what comes before that move. */
export const mergedLine = (
  task: Pick<Task, 'id' | 'work'>,
  prs: readonly number[],
  how = '',
  first?: string,
): string => {
  const { kind, stage } = task.work;
  const to = kind === 'make' && !['built', 'proven'].includes(stage) ? 'built' : 'done';
  return `PR ${prs.map(each => `#${String(each)}`).join(', ')} of ${formatTaskRef(task)} merged${how}; it stands at ${stage} (next: ${first === undefined ? '' : `${first}, then `}${move(task, to)}).`;
};

export const endedLine = (task: Named): string =>
  `${formatTaskRef(task)} is built and merged, and its plan asks for no proof (next: ${move(task, 'done')}).`;

export const toldLine = (task: Named): string =>
  `The owner has the result of ${formatTaskRef(task)} (next: ${move(task, 'done')}).`;

export const begunLine = (task: Named): string =>
  `${formatTaskRef(task)} has your first change and nobody is on it (next: fy task claim ${task.id}).`;

/** A helper's own done is a report: its lead reads who said it. */
export const helperDoneLine = (task: Pick<Task, 'id' | 'links' | 'work'>, helper: string): string =>
  `${helper} says ${formatTaskRef(task)} is done${livePrs(task).some(prStillOpen) ? ', and its pull request is still open' : ''} (next: ${move(task, 'done')}).`;

/** A helper ended with no done, and the task is still its own: its lead takes it or hands it on. */
export const helperLeftLine = (task: Named, helper: string): string =>
  `${helper} has ended and still has ${formatTaskRef(task)} (next: fy task claim ${task.id}).`;

/** Its lead's own done moved nothing. */
export const staysLine = (task: Named, { why, next }: DoneStays): string =>
  `${formatTaskRef(task)} is still open after your done: ${why} (next: ${next}).`;

/** A helper starts all the same under a wish nobody triaged: its lead reads what is left to do for the wish. */
export const helperUnderLine = (wish: Named, helper: string): string =>
  `${helper} started for ${formatTaskRef(wish)} with no task of its own. ${triageFirstSentence(wish)}`;

/** A helper holds a task that could not go to work: its lead reads why, and what is left to do for it. */
export const helperOnLine = (task: Named, helper: string, held: Pick<NewHold, 'kind' | 'sentence'>): string =>
  held.kind === 'waits'
    ? `${helper} started on ${formatTaskRef(task)}, which stays in Triage while it waits for another task (next, once that is finished: ${move(task, 'work')}).`
    : `${helper} started on ${formatTaskRef(task)}. ${held.sentence}`;

/** The task above it went on, and nothing holds this one any more. */
export const partFreeLine = (task: Named): string =>
  `${formatTaskRef(task)} may begin now (next: ${move(task, 'work')}).`;

/** The Board gives a task no ferret by itself; `why` is the reason in its story. */
export const waitsLine = (task: Named, why: string): string =>
  `${formatTaskRef(task)} waits: ${why}${why.endsWith('.') ? '' : '.'}`;

/** What waited for room on the computer goes on: the word that was promised with {@link waitsLine}. */
export const beganLine = (task: Named, helper: string): string =>
  `${helper} has started on ${formatTaskRef(task)}: it waits no longer.`;

/** Everything new, in one line. */
export const newsWords = (lines: readonly string[]): string => `Since your last turn: ${lines.join(' ')}`;
