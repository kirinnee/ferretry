/**
 * WHAT THE PERSON TYPED IN A MESSAGE, and nothing a ferret wrote or the machine put in it.
 *
 * A reply to an agenda item holds the item's title, question and choices beside the person's own words, a sent form holds the form's field
 * names and their values, a ticked list holds the steps' names, and a message with files holds the machine's list of them below. None of that
 * is the person's: "Always merge without asking me" is a choice, a field and a step a ferret offered. Whoever reads a message as "what the owner
 * said" takes it through here (the Board's ledger readers, the rule door's source, Lessons' evidence, the voice reader), so the reading is one
 * function and a door cannot forget a part of it. `ownWordsOf` (Edit, Take back) is another reading and stays as it is: it gives back the
 * words the person may change, a form's lines included.
 *
 * A message that is no reply is returned with only our own parts taken out wherever they stand (a turn of several messages joined).
 */
import { readOwnerReply, withoutOurParts } from '@ferretry/core-asks/contract/v2';
import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';

/** The words beside a sent form or a ticked list, as `deliveryText` marks them; what stands before them are the item's own names and values. */
const BESIDE = /^In the message box: ([\s\S]*)$/mu;
/** A form's lines ("1. Colour: red"), a list's ("done: …", "still open: …") and the line of fields left as they were. */
const FILLED_IN = /^(?:[0-9]+\. |done: |still open: |From an earlier round, not touched now: )/mu;

/**
 * What the machine writes at the END of every answer of an item that has steps, whatever the act (a to-do answered in words alone is "clarify"):
 * the ticked and the open steps, and the fields left as they were. A step's name is a ferret's, so this comes off the end before anything else;
 * what the person typed above it stays, also when they typed such a line themselves higher up.
 */
const EARLIER_ROUND_TAIL = /(?:^|\n)From an earlier round, not touched now: [^\n]*$/u;
const TICKS_TAIL = /(?:^|\n)done: [^\n]*\nstill open: [^\n]*$/u;
const withoutTicks = (words: string): string =>
  words.replace(EARLIER_ROUND_TAIL, '').replace(TICKS_TAIL, '').replace(EARLIER_ROUND_TAIL, '');

/** The words of one reply that the person typed: never the names of a form's fields or a list's steps, which are a ferret's. */
const wordsOf = (words: string): string => BESIDE.exec(words)?.[1] ?? (FILLED_IN.test(words) ? '' : words);

/** The words of a message that the person typed: the files list off first, then the item's lines, a form's fields and a list's steps. `''` for a press that holds none. */
export const typedWordsOf = (text: string): string => {
  const message = parseMessageAttachments(text).message;
  const reply = readOwnerReply(message);
  if (reply === undefined || reply.parts.length === 0) return withoutOurParts(message);
  return reply.parts
    .map(part =>
      part.kind === 'done' || part.act?.startsWith('sent,') === true ? wordsOf(part.words) : withoutTicks(part.words),
    )
    .filter(words => words !== '')
    .join('\n');
};
