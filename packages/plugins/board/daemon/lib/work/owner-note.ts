/**
 * WHAT THE OWNER WROTE WITH A YES (or a "Not now") to a plan or a design. It stands on the task with their later words, whole: so the task's page, the brief of
 * a ferret that is started for it and the rounds that check the work all read it, and it needs no second message. No part of the program reads what it says:
 * it lifts no limit and answers no other question, and the lead is told that the yes is to the version as it was shown.
 */
import { type BoardClarification, MAX_BOARD_CLARIFICATIONS, type Task } from '../../../contract/index.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';

/** The words as they count: nothing typed, or only blanks, is no note. */
export const noteOf = (text: string | undefined): string | undefined => {
  const words = text?.trim() ?? '';
  return words === '' ? undefined : words;
};

/** The task with the note on it. `beside` says what it came with ("the yes to spec version 3"). A task that holds no more of them keeps it in its story. */
export const withOwnerNote = (
  task: Task,
  note: string | undefined,
  beside: string,
  context: Pick<TaskContext, 'now' | 'actor'>,
): Task => {
  if (note === undefined) return task;
  const source = `written with ${beside}`;
  const said = withEvent(task, { type: 'clarified', text: note, source }, context);
  if (task.clarifications.length >= MAX_BOARD_CLARIFICATIONS) return said;
  const clarification: BoardClarification = { text: note, source, at: context.now, by: context.actor };
  return { ...said, clarifications: [...task.clarifications, clarification] };
};

const quoted = (words: string): string =>
  words
    .split(/\r?\n/u)
    .map(line => `> ${line}`)
    .join('\n');

/** How a yes with a note ends for whoever does the work. `shown`: what the yes is to ("version 3"). The words come last, so a line that is cut keeps the rule. */
export const withYesNote = (line: string, note: string | undefined, shown: string): string =>
  note === undefined
    ? line
    : `${line} They wrote something with the yes: keep to it. The yes is to ${shown} as they saw it, so where their words ask for more than it holds, write a new version and ask again before you do that part.\n${quoted(note)}`;

/** The same for a "Not now". */
export const withParkNote = (line: string, note: string | undefined): string =>
  note === undefined ? line : `${line} They wrote with it:\n${quoted(note)}`;
