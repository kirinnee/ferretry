import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * The owner's chat with a ferret, as `fy agenda log` reads it: the v4 ENGINE's `ask.owner-chat:conversation` hook, not
 * part of AsksApi v2. Defined here (v2 owns it; the v1 barrel re-exports from here). A1 states whether asks.sqlite
 * delivers through ask.delivery; if so it adds a conformance test.
 */

/** One message the owner sent a ferret, its words as they typed them (a chat reply's `[re !A5 …]` heading is not theirs). */
export interface AskOwnerChatMessage {
  /** The id the message has in the ferret's queue and send ledger. */
  readonly messageId: string;
  readonly at: string;
  readonly text: string;
}

export type AskOwnerChatLookup =
  | { readonly ok: true; readonly message: AskOwnerChatMessage }
  /** `none`: the owner sent nothing; `unknown`: no such message for this ferret; `not-owner`: it is not the owner's. */
  | { readonly ok: false; readonly reason: 'none' | 'unknown' | 'not-owner' };

/**
 * THE OWNER'S CHAT, as `fy agenda log` reads it: the messages the owner sent THIS ferret, from the ferret's own message
 * store (its queue and its send ledger). Conversation owns that store, so Conversation provides it under
 * `ask.owner-chat:conversation`; unprovided (Conversation off), nothing can be logged and `agenda log` says so.
 */
export interface AskOwnerChat {
  /** The owner's latest message to the ferret, or the one with `messageId`. Total: an unreadable store is `none`/`unknown`. */
  find(ferret: string, messageId?: string): Promise<AskOwnerChatLookup>;
}

/** The one key `ask.owner-chat` is provided under. */
export const ASK_OWNER_CHAT_KEY = 'conversation' as const;

export const AskOwnerChats = defineHook('ask.owner-chat', {
  mode: 'provide',
  key: z.literal(ASK_OWNER_CHAT_KEY),
  takers: ['conversation'],
  value: z.custom<AskOwnerChat>(),
});
