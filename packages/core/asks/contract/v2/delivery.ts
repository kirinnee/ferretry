import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * How an answer is typed into a ferret: the `ask.delivery:ferret` hook, which the outbox drainer reads (Conversation is its one
 * provider). Defined here; the barrel re-exports from here.
 */

/**
 * Thrown by a delivery when NOTHING was typed and the same batch may simply be tried again later: the ferret's
 * composer held a person's draft, could not be read, or the ferret is still starting (today's `AgendaNotTyped`).
 */
export class AskNotTypedError extends Error {
  override readonly name = 'AskNotTypedError';
}

/**
 * Thrown by a delivery when the ferret is GONE for good (deleted, forgotten: the send path answered `not_found`): trying again
 * can never work, so the drainer ends the answer's outbox row and says on the item that it did not arrive. Any other refusal,
 * a stopped ferret included, is retried without end: an answer of the owner is never given up.
 */
export class AskFerretGoneError extends Error {
  override readonly name = 'AskFerretGoneError';
}

/**
 * Thrown by a delivery when the ferret is STOPPED and this try may not start it (a later try of a waiting answer, or a ferret somebody stopped after the
 * answer): the answer waits, is retried, and the item says so at the first such refusal. Nobody compares its text.
 */
export class AskFerretStoppedError extends Error {
  override readonly name = 'AskFerretStoppedError';
}

/**
 * How one try may go. `mayStart: false` (a later try of a waiting answer): a ferret that is stopped is a plain refusal and NOTHING is sent,
 * so a waiting answer never starts a ferret that somebody stopped; a running ferret gets the message once. Absent = today's: it may start it.
 */
export interface AskSendOptions {
  readonly mayStart: boolean;
  /**
   * When the owner gave the answer (ISO instant). A try that may start the ferret still does NOT when the ferret was stopped AFTER this time:
   * somebody stopped it on purpose after the answer, and a stop stays stopped. Absent (a `tell`, an act not found): only `mayStart` decides.
   */
  readonly answeredAt?: string;
  /** The ferret whose own message it is: it arrives as one ferret's message to another, never as the owner's or Ferretry's words. */
  readonly from?: string;
}

/** What a ferret's composer holds: nothing (a dim ghost suggestion is nothing), text, or no reading. */
export type AskComposerState = 'empty' | 'occupied' | 'unreadable';

/** What the send ledger can prove about a batch it accepted. */
export type AskReceipt =
  | { readonly state: 'delivered' }
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly reason: string };

/**
 * How the owner's answers reach a ferret (today's `AgendaMessenger`, `AgendaComposer` and `AgendaReceipts`): a queued,
 * non-interrupting message into the ferret's own terminal, idempotent under its send id. Typing into a ferret is
 * Conversation's, so Conversation provides it under `ask.delivery:ferret`. Unprovided, answers stay held in the
 * ferret's outbox exactly as when nothing could be typed.
 */
export interface AskDelivery {
  /**
   * Resolves once the send path has ACCEPTED the message — not once it arrived. Rejects with {@link AskNotTypedError}
   * when nothing was typed and it may be tried again, with {@link AskFerretGoneError} when the ferret is gone for good (never
   * tried again), and with any other error when the send was refused outright (tried again, without end, with a warning).
   */
  send(ferret: string, message: string, sendId: string, options?: AskSendOptions): Promise<void>;
  /** Read before anything is typed; absent, the composer is taken as empty. */
  composer?(ferret: string): Promise<AskComposerState>;
  /** Delivered only when the transcript holds it; absent, an accepted send counts as delivered. */
  receipt?(ferret: string, sendId: string): Promise<AskReceipt>;
}

/** The one key `ask.delivery` is provided under. */
export const ASK_DELIVERY_KEY = 'ferret' as const;

export const AskDeliveries = defineHook('ask.delivery', {
  mode: 'provide',
  key: z.literal(ASK_DELIVERY_KEY),
  takers: ['conversation'],
  value: z.custom<AskDelivery>(),
});

/**
 * What the owner said to a ferret, read by the rules a ferret writes down (`contract/rules.ts`): a rule is "from the owner's own
 * words" only when its words stand in a message the owner really sent that ferret. Conversation provides it under
 * `ask.owner-words:ferret` (its queue, send ledger and turn documents); unprovided, or when the read fails, a rule is NOT confirmed.
 * It throws when what the owner said cannot be read (a failed read is never "the owner said nothing").
 */
export interface OwnerWordsRead {
  said(ferret: string): Promise<readonly string[]>;
}

/** The one key `ask.owner-words` is provided under. */
export const OWNER_WORDS_KEY = 'ferret' as const;

export const OwnerWordsReads = defineHook('ask.owner-words', {
  mode: 'provide',
  key: z.literal(OWNER_WORDS_KEY),
  takers: ['conversation'],
  value: z.custom<OwnerWordsRead>(),
});
