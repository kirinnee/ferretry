/** The words the agenda puts on screen after an answer or a Later, in one place so a rename is one edit (the deck and the item page both say them). */

/** A pressed answer: said at the press, before the machine has it, so it says what the owner did and not where the answer is. */
const ANSWERED = 'Answered';
/** What was sent, as a small type and not a magic word: a form, or one pressed choice by its own label (an option may really be called "form"). */
export type Sent =
  | { readonly sent: 'form' }
  | { readonly sent: 'choice'; readonly label: string }
  /** Typed words, and the ferret they went to. */
  | { readonly sent: 'words'; readonly to: string | undefined }
  /** Not needed: its own line says it, with the Undo (`not-needed.ts`), so no other line does. */
  | { readonly sent: 'closed' };

/** A pressed choice, said by its label; nothing to say when it has none. */
export const choiceSent = (label: string | undefined): Sent | undefined =>
  label === undefined || label === '' ? undefined : { sent: 'choice', label };

const sentTo = (name: string | undefined): string => (name === undefined ? 'Sent' : `Sent to ${name}`);

/** The line a sent answer leaves behind, for the deck's bar and the place the page goes back to. */
export const sentLine = (sent: Sent | undefined): string =>
  sent?.sent === 'words'
    ? `${sentTo(sent.to)}.`
    : sent === undefined || sent.sent !== 'choice'
      ? `${ANSWERED}.`
      : `${ANSWERED}: ${sent.label}`;
/** The same over the NEXT item or the list, where it must say which item it was: that page has a title of its own. */
export const answeredLine = (title: string, sent: Sent | undefined): string =>
  title === ''
    ? sentLine(sent)
    : sent?.sent === 'words'
      ? `${sentTo(sent.to)}, about “${title}”.`
      : `${ANSWERED} “${title}”${sent === undefined || sent.sent !== 'choice' ? '.' : `: ${sent.label}`}`;

/** Not needed, said wherever the person is by then: one short line, for on a phone it lies over the head of the next item. */
export const CLOSED_LINE = 'Closed as not needed.';

/** A Later or an answer nobody knows arrived: never the words of a refusal. */
export const NOT_SURE = 'Not sure this arrived. Look at the item before you try again.';

/** How the sentence of an answer begins that did not count (`CHANGED_SINCE`). */
const DID_NOT_COUNT = 'Your answer did not count';

/** An answer that did not count, told away from its item: with the title, and never "not taken" where nobody knows. */
export const refusedLine = (title: string | undefined, message: string): string => {
  const named = title === undefined || title.trim() === '' ? 'one item' : `“${title.trim()}”`;
  return message === NOT_SURE
    ? `Not sure your answer to ${named} arrived. Look at it before you try again.`
    : message.startsWith(DID_NOT_COUNT)
      ? `Your answer to ${named} did not count${message.slice(DID_NOT_COUNT.length)}`
      : `Your answer to ${named} was not taken. ${message}`;
};
