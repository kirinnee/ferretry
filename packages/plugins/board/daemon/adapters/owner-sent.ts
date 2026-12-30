import { readOwnerReply } from '@ferretry/core-asks/contract/v2';
import { typedWordsOf } from '@ferretry/plugin-conversation/contract';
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

/** What the owner typed: the one reading of the Conversation contract (no ids, titles, questions, choices, form fields, steps or file list). */
const typedIn = (message: string): string => typedWordsOf(message);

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
