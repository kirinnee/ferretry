import { readOwnerReply, withoutOurParts } from '@ferretry/core-asks/contract/v2';
import type { Sent } from '../lib/ask-first/owner-messages.ts';

/** A message as the send ledger names it: who sent it, and by which door. */
export interface LedgerSend {
  readonly sendId: string;
  readonly message: string;
  readonly at: string;
  /** The ledger names a person as its sender, and no ferret (`ConversationLedger`). */
  readonly byPerson: boolean;
  /** The owner typed it in the chat. */
  readonly byOwner: boolean;
}

/** An answer Asks delivered from the owner's agenda. */
const DELIVERED = /^deliver:/u;

/** The words beside a sent form or a ticked list, as `deliveryText` marks them; what stands before them are the item's own names and values. */
const BESIDE = /^In the message box: ([\s\S]*)$/mu;
/** A form's lines ("1. Colour: red") and a list's ("done: …", "still open: …"). */
const FILLED_IN = /^(?:[0-9]+\. |done: |still open: )/mu;

/** The words of one reply that the owner typed: never the names of a form's fields, which are a ferret's. */
const wordsOf = (words: string): string => BESIDE.exec(words)?.[1] ?? (FILLED_IN.test(words) ? '' : words);

/** What the owner typed, without the ids and titles of the items in front of it. */
const typedIn = (message: string): string => {
  const reply = readOwnerReply(message);
  // Not one reply (a turn of several messages joined): a ferret's question and choices are taken out wherever they stand, the rest stays.
  if (reply === undefined) return withoutOurParts(message);
  return reply.parts
    .map(part => (part.kind === 'done' || part.act?.startsWith('sent,') === true ? wordsOf(part.words) : part.words))
    .join('\n');
};

/**
 * A send as the rule about wishes reads it. Two doors are the owner's: the chat, and an answer on the agenda, of which only the words
 * TYPED count: a press is an answer to a ferret's own question, and the title in front of it is the ferret's.
 */
export const sentOf = (send: LedgerSend): Sent => {
  // The id alone proves nothing: whoever sends may choose it.
  if (!send.byOwner && !(send.byPerson && DELIVERED.test(send.sendId)))
    return { text: send.message, at: send.at, byOwner: false };
  const text = typedIn(send.message).trim();
  // A delivery that is no reply of the owner's (their lead answered for them, a sentence nobody reads) is not theirs.
  const read = send.byOwner || readOwnerReply(send.message) !== undefined;
  return { text, at: send.at, byOwner: read && text !== '' };
};
