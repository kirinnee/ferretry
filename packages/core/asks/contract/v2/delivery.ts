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
  send(ferret: string, message: string, sendId: string): Promise<void>;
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
