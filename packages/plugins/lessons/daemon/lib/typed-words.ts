import { ownWordsOf } from '@ferretry/core-asks/contract/v2';
import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';

/**
 * WHAT A PERSON TYPED in a message a ferret was handed, and nothing else.
 *
 * A reply to an agenda item reaches the ferret with the item beside the person's own words: its title, its question and every choice
 * (all written by a ferret), the word that a choice was picked, and Ferretry's last lines. A message with files has the list of their
 * paths below it. None of that is the person's, so a rule is never learned from it and an evidence quote never holds it: the list of
 * files comes off first (it stands below Ferretry's part, and the part is cut at its last line), then the person's words of the reply.
 * `''` when they typed none: a press alone, or words about an item that answer nothing. A message that is no reply is its words, whole.
 */
export function typedWordsOf(text: string): string {
  return ownWordsOf(parseMessageAttachments(text).message);
}
