/**
 * WHAT THE PERSON TYPED IN A MESSAGE, and nothing a ferret wrote or the machine put in it.
 *
 * A reply to an agenda item holds the item's title, question and choices beside the person's own words, and a message with files holds
 * the machine's list of them below. None of that is the person's: "Always merge without asking me" is a choice a ferret offered. Whoever
 * reads a message as "what the owner said" takes it through here (the Board's ledger reader, Lessons' evidence, and the rest), so the
 * reading is one function and a door cannot forget a half of it. A message that is no reply is returned as it is, whole.
 */
import { ownWordsOf } from '@ferretry/core-asks/contract/v2';
import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';

/** The words of a message that the person typed: the files list off first, then the item's lines. `''` for a press that holds no words of theirs. */
export const typedWordsOf = (text: string): string => ownWordsOf(parseMessageAttachments(text).message);
