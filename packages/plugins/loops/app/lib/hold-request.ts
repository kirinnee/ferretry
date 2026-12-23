/**
 * THE BODY OF THE BOARD'S HOLD ROUTE (`POST /v1/board/tasks/:taskId/hold`), as the stopped-loop card sends it.
 *
 * `WorkHoldRequestSchema` is written by the Board's own helper and will be exported from `@ferretry/plugin-board/contract`; it
 * is not in the contract yet, so this mirrors its three fields. Once it is exported, replace {@link HoldBody} with its inferred
 * type and delete the mirror. The three choices are the owner's whole menu: Split has no code and is never offered.
 */

const HOLD_CHOICE_NAMES = ['more-rounds', 'new-spec', 'drop'] as const;
export type HoldChoice = (typeof HOLD_CHOICE_NAMES)[number];

/** The most characters of the owner's words the route takes. */
export const MAX_HOLD_WORDS = 2000;

export interface HoldBody {
  /** The hold's own key, `ownerHold.ask` (`loops.trip:<task>:g<n>:<round>`): the route answers only while it still stands. */
  readonly ask: string;
  readonly choice: HoldChoice;
  readonly words?: string;
}

/** The three choices in the order the owner reads them, each with what it does in one sentence. */
export const HOLD_CHOICES: readonly { readonly choice: HoldChoice; readonly label: string; readonly means: string }[] =
  [
    {
      choice: 'more-rounds',
      label: 'More rounds',
      means: 'sends it back to work; the lead then runs the rounds again.',
    },
    { choice: 'new-spec', label: 'New spec', means: 'parks it, so the lead can write a new spec.' },
    { choice: 'drop', label: 'Drop it', means: 'closes the task for good (asks once more).' },
  ];

/** The body for one choice: his words go along when there are any (trimmed here; the field keeps what he typed). */
export const holdRequest = (ask: string, choice: HoldChoice, words: string): HoldBody => {
  const said = words.trim();
  return said === '' ? { ask, choice } : { ask, choice, words: said.slice(0, MAX_HOLD_WORDS) };
};
