/**
 * THE BODY OF THE BOARD'S HOLD ROUTE (`POST /v1/board/tasks/:taskId/hold`), as the stopped-loop card sends it.
 *
 * The request shape, the choices and the words limit belong to the Board's contract; this file only adds what the card
 * shows for each choice and trims the owner's words into that shape. Split has no code and is never offered.
 */
import { WORK_HOLD_WORDS_MAX, type WorkHoldChoice, type WorkHoldRequest } from '@ferretry/plugin-board/contract';

/** The three choices in the order the owner reads them, each with what it does in one sentence. */
export const HOLD_CHOICES: readonly {
  readonly choice: WorkHoldChoice;
  readonly label: string;
  readonly means: string;
}[] = [
  {
    choice: 'more-rounds',
    label: 'More rounds',
    means: 'sends it back to work; the lead then runs the rounds again.',
  },
  { choice: 'new-spec', label: 'New spec', means: 'parks it, so the lead can write a new spec.' },
  { choice: 'drop', label: 'Drop it', means: 'closes the task for good (asks once more).' },
];

/** The most characters of the owner's words the field takes. */
export const MAX_HOLD_WORDS = WORK_HOLD_WORDS_MAX;

/** The body for one choice: his words go along when there are any (trimmed here; the field keeps what he typed). */
export const holdRequest = (ask: string, choice: WorkHoldChoice, words: string): WorkHoldRequest => {
  const said = words.trim();
  return said === '' ? { ask, choice } : { ask, choice, words: said.slice(0, MAX_HOLD_WORDS) };
};
