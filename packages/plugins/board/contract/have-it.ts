/**
 * "I HAVE IT", said of a task (docs/board.md "A ferret has it"): a note of the ferret in the task's story, so an older build reads it as
 * the note it is. Pure: what the story says. How long the word holds is the Board's (`lib/board/have-it.ts`).
 */
import type { TaskEvent, TaskEventType } from './wire.ts';

/** The whole text of the note. */
export const HAVE_IT = 'I have it';

/** One ferret said that it has the task. */
export interface Take {
  readonly by: string;
  /** Its name as the story keeps it. */
  readonly name: string;
  readonly at: string;
}

export const isTake = (event: TaskEvent): boolean =>
  event.type === 'note' && event.actor.kind === 'ferret' && event.text === HAVE_IT;

const takeOf = (event: TaskEvent): Take | undefined =>
  isTake(event) && event.actor.kind === 'ferret'
    ? { by: event.actor.ferret, name: event.actor.name, at: event.at }
    : undefined;

/** Every take the story carries, oldest first. */
export const takesOf = (history: readonly TaskEvent[]): readonly Take[] =>
  history.flatMap(event => takeOf(event) ?? []);

/** What ends the word at once: the task goes to another ferret or lead, moves a stage, is put aside or blocked, or is over. */
const ENDS: ReadonlySet<TaskEventType> = new Set(['assigned', 'staged', 'triaged', 'blocked', 'superseded', 'dropped']);

/** The takes that nothing in the story has ended, oldest first. */
export const standingTakes = (history: readonly TaskEvent[]): readonly Take[] =>
  takesOf(history.slice(history.findLastIndex(event => ENDS.has(event.type)) + 1));

/** The last of them. */
export const standingTake = (history: readonly TaskEvent[]): Take | undefined => standingTakes(history).at(-1);
