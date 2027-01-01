import type { Instant } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The one key `ferrets.wake` is provided under: a wake has exactly one deliverer, the Mailbox. */
export const FERRET_WAKE_KEY = 'mailbox';

/**
 * What the deliverer answers to a wake: it took it (and where it is now), or it said no, in a closed word. `at` is the
 * instant the message was DELIVERED, when `state` is `delivered` and the deliverer knows it: a caller that looks again later
 * (a poll) must not take its own clock for it. Absent: the deliverer does not know.
 *
 * `unproven` is there when the message was typed but nothing proves that it landed, and says so in the deliverer's words. A caller
 * whose ferret would sleep on treats it as the failed wake it may be; only one that watches for the answer may take it for typed.
 */
export type WakeReceipt =
  | {
      readonly kind: 'accepted';
      readonly sendId: string;
      readonly state: 'queued' | 'typing' | 'delivered';
      readonly at?: Instant;
      readonly unproven?: string;
    }
  | { readonly kind: 'refused'; readonly reason: string };

/**
 * What the deliverer knows of the messages typed into a ferret, for the over-without-done judge. `pending`: whether a message is
 * queued, being typed, held or accepted and not yet delivered — `none` is a positive "no", `some` a yes, `unknown` when the queue
 * or the ledger could not be read in full (then no instant is named). The instants are when a message was TYPED (the attempt, never
 * the later proof): `lastHandedAt` is the newest of ANY message but the judge's own question, `lastWorkAt` the same without
 * messages from Ferretry itself (the Warden, the monitor). A message whose sender is not named counts as work. Absent: none was typed.
 */
export interface PendingFacts {
  readonly pending: 'none' | 'some' | 'unknown';
  readonly lastHandedAt?: Instant;
  readonly lastWorkAt?: Instant;
}

/** The Mailbox's side of a wake: hand it a message and it owns delivery, retry and the receipt. */
export interface WakeDelivery {
  /** Hand the wake to whoever delivers messages; `key` is the park's (`wakeSendId`), so a repeat is the same message. */
  wake(ferret: FerretId, request: { readonly key: string; readonly text: string }): Promise<WakeReceipt>;
  /**
   * Keeps the turn a relaunch could not type (`owedTurnId`) and types it when the ferret is ready. Called from inside the ferret's own act
   * queue, which the typing needs too: it answers once the turn is on disk and never waits for its delivery. False: nobody took it.
   */
  owe?(ferret: FerretId, turn: { readonly key: string; readonly text: string }): Promise<boolean>;
  /** What is queued for the ferret and when the last messages were typed into it ({@link PendingFacts}); only `none` lets the judge ask. */
  pendingFor(ferret: FerretId): Promise<PendingFacts>;
}

/**
 * How a ferret whose declared wait ended is told so. The Mailbox delivers every message (queue, gates, retry, receipt)
 * and `@ferretry/core-mailbox` depends on this package, so Ferrets cannot import it: Ferrets offers this hook and the
 * Mailbox fills it, the same shape as `ferrets.compaction-history`.
 *
 * Never on the security path beyond "only the Mailbox provides it" (`takers`): the text that crosses is the wake's own
 * fixed words, never a transcript, a screen or a draft. With no provider the monitor falls back to the harness seam
 * Ferrets already owns, so a daemon composed without a Mailbox still wakes its ferrets.
 */
export const FerretWake = defineHook('ferrets.wake', {
  mode: 'provide',
  key: z.literal(FERRET_WAKE_KEY),
  value: z.custom<WakeDelivery>(),
  takers: ['mailbox'],
});
