/**
 * `fy signal done` ON THE BOARD (`board-design.md` §3.1 item 5), as pure rules: the done message becomes a note on the
 * ferret's focus task. A task finishes by its stage, never by a ferret saying it is done.
 */
import { MAX_TASK_NOTE_LENGTH } from '../../../contract/index.ts';

/** What a `done` with no message says on the task. */
const DONE_WITHOUT_MESSAGE = 'signalled done';
/** How the note of a done with a message begins. */
export const DONE_PREFIX = 'done: ';

/** Text cut to a field's limit, saying it was cut. */
export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** The done message as the task's note. */
export const doneNote = (message: string | undefined): string => {
  const said = message?.trim() ?? '';
  return clip(said === '' ? DONE_WITHOUT_MESSAGE : `${DONE_PREFIX}${said}`, MAX_TASK_NOTE_LENGTH);
};
