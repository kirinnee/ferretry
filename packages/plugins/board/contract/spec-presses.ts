/**
 * THE BOARD'S WORDS TO A LEAD WHEN THE OWNER DECIDED ITS SPEC, and the one reader of them.
 *
 * The owner's yes to a plan ("Approve"), their wish for changes (with their own words, or without) and their "Not now" reach the task's lead as
 * a message the Board writes (`daemon/spec-wiring.ts`). A chat draws such a message as a card of what the owner decided instead of a line of
 * words (`app/views/press-message-panel.tsx`), so the writer and the reader of these sentences stand TOGETHER here: the writer builds the
 * opening of each sentence with these functions, the reader reads the same opening back, and the rest of a sentence (what the lead is to do
 * next) is the lead's, never read and never drawn.
 *
 * Only the Board's own message is read (the caller says that from the send's own record); an opening that is not exactly one of these three
 * is no press, and the chat keeps its grey line.
 */
import { formatTaskRef } from './refs.ts';

/** `the spec of &F7 (version 2)`: how a plan is named in these sentences. */
export const specPlanWords = (task: string, version: number): string =>
  `the spec of ${formatTaskRef({ id: task })} (version ${String(version)})`;

/** `The owner approved the spec of &F7 (version 2)`, with `, with no loop` when the plan asked for none. */
export const specApprovedOpening = (plan: string, noLoop = false): string =>
  `The owner approved ${plan}${noLoop ? ', with no loop' : ''}`;

/** `The owner wants changes to the spec of &F7 (version 2)`. */
export const specChangesOpening = (plan: string): string => `The owner wants changes to ${plan}`;

/** The words that follow it when the owner wrote none. */
export const SPEC_CHANGES_NO_WORDS = ' but wrote no words';

/** The sentence's end after the owner's own words: the lead is to write the plan again. */
export const SPEC_CHANGES_END = ' Write a new version.';

/** `The owner parked &F7 for now`. */
export const specParkedOpening = (task: string): string => `The owner parked ${formatTaskRef({ id: task })} for now`;

/** What the owner decided about a plan, as read back from the Board's message. */
export type SpecPress =
  | { readonly kind: 'approved'; readonly task: string; readonly version: number; readonly noLoop: boolean }
  | { readonly kind: 'changes'; readonly task: string; readonly version: number; readonly words: string }
  | { readonly kind: 'parked'; readonly task: string };

const TASK = '&([BFIC][1-9][0-9]{0,8})';
const APPROVED = new RegExp(`^The owner approved the spec of ${TASK} \\(version ([0-9]+)\\)(, with no loop)?: `, 'u');
const CHANGES = new RegExp(
  `^The owner wants changes to the spec of ${TASK} \\(version ([0-9]+)\\)(?: but wrote no words: |: )`,
  'u',
);
const PARKED = new RegExp(`^The owner parked ${TASK} for now: `, 'u');

/** The Board's message read as what the owner decided about a plan, or `undefined` when it is anything else (the caller knows the Board wrote it). */
export function readSpecPress(text: string): SpecPress | undefined {
  const sentence = text.trim();
  const approved = APPROVED.exec(sentence);
  if (approved !== null)
    return {
      kind: 'approved',
      task: approved[1] as string,
      version: Number(approved[2]),
      noLoop: approved[3] !== undefined,
    };
  const parked = PARKED.exec(sentence);
  if (parked !== null) return { kind: 'parked', task: parked[1] as string };
  const changes = CHANGES.exec(sentence);
  if (changes === null) return undefined;
  const rest = sentence.slice(changes[0].length);
  const wrote = !changes[0].includes(SPEC_CHANGES_NO_WORDS);
  // With words, the sentence ends with the order to write a new version: without it this is not the Board's sentence.
  if (wrote && !rest.endsWith(SPEC_CHANGES_END)) return undefined;
  return {
    kind: 'changes',
    task: changes[1] as string,
    version: Number(changes[2]),
    words: wrote ? rest.slice(0, rest.length - SPEC_CHANGES_END.length).trim() : '',
  };
}
