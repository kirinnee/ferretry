/**
 * THE PACK'S MESSAGES — `GET /v1/ferrets/:ferretId/pack/messages` (docs/pack-mode.md § Who wrote to whom). Who sent a
 * message to whom, when, and what became of it, for the ferrets of one pack: the data of the Pack view's sequence diagram.
 *
 * NO MESSAGE TEXT leaves the daemon: a row is two names, a time and an outcome word. What the daemon cannot see is said in
 * {@link PackMessagesSchema}'s counts, never hidden:
 *  - a send REFUSED at the route (a name nobody has, a ferret out of reach) was never accepted, so it has no record at all;
 *  - a message from a pack member to a ferret OUTSIDE the pack lives in that other ferret's store, which is never opened: it is not counted, and the screen says so;
 *  - a member whose stores could not be read is counted in `unreadable`.
 */
import { InstantSchema, NonNegativeIntegerSchema } from '@ferretry/std';
import { z } from 'zod';

/** The most messages one read may ask for, and what it gets without asking. */
export const PACK_MESSAGES_MAX = 500;
export const PACK_MESSAGES_DEFAULT = 200;
/** The most pack members whose stores one read opens: each is a whole store, so the read is bounded by members, not messages. */
export const PACK_MESSAGES_MEMBERS_MAX = 64;

/**
 * What became of a message, in a person's words:
 *  - `delivered`: it reached the receiver's screen (or was read there);
 *  - `waiting`: accepted and not yet typed — the receiver is busy, or a person is typing;
 *  - `unsure`: typed but the daemon could not prove it landed, so it may have;
 *  - `not-delivered`: cancelled, failed, or proven absent.
 */
export const PACK_MESSAGE_OUTCOMES = ['delivered', 'waiting', 'unsure', 'not-delivered'] as const;
export const PackMessageOutcomeSchema = z.enum(PACK_MESSAGE_OUTCOMES);
export type PackMessageOutcome = z.infer<typeof PackMessageOutcomeSchema>;

/**
 * One end of a message. A ferret has its id and name; the OWNER (a person writing in a ferret's chat) and FERRETRY (the
 * daemon's own notices: the Warden, Agenda, Board…) are senders with no ferret behind them.
 */
export const PackSenderSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ferret'), id: z.string().min(1), name: z.string().min(1) }),
  z.strictObject({ kind: z.literal('owner') }),
  z.strictObject({ kind: z.literal('ferretry'), feature: z.string().min(1).optional() }),
]);
export type PackSender = z.infer<typeof PackSenderSchema>;

export const PackMessageSchema = z.strictObject({
  /** The id of the message (the sender's send id), the row's identity. */
  id: z.string().min(1),
  at: InstantSchema,
  from: PackSenderSchema,
  /** Always a ferret of this pack. */
  to: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  outcome: PackMessageOutcomeSchema,
});
export type PackMessage = z.infer<typeof PackMessageSchema>;

/** A ferret that can be a lifeline: the asked ferret first, its helpers after it in tree order. */
export const PackLifelineSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });
export type PackLifeline = z.infer<typeof PackLifelineSchema>;

/**
 * `GET /v1/ferrets/:ferretId/pack/messages?limit=&ferretry=` — newest first, cut to `limit`; `total` counts every message
 * the read found before the cut. Ferretry's own notices are LEFT OUT unless `ferretry=1` (a Warden nudge every few minutes
 * would bury what the ferrets said to each other); `ferretryTotal` says how many there were so the app can offer them.
 */
export const PackMessagesSchema = z.strictObject({
  root: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  at: InstantSchema,
  /** The pack's ferrets, lead first, then helpers in tree order: the diagram's lifelines. */
  members: z.array(PackLifelineSchema),
  total: NonNegativeIntegerSchema,
  messages: z.array(PackMessageSchema),
  /** Ferretry's own notices found and not returned (0 when `ferretry=1` asked for them). */
  ferretryTotal: NonNegativeIntegerSchema,
  /** Messages TO a pack member from a ferret outside it (counted, not drawn). */
  fromOutsideTotal: NonNegativeIntegerSchema,
  /** Pack members whose messages could not be read (a store that would not open). */
  unreadable: NonNegativeIntegerSchema,
  /** Pack members left unread because a read opens at most {@link PACK_MESSAGES_MEMBERS_MAX}. */
  notRead: NonNegativeIntegerSchema,
});
export type PackMessages = z.infer<typeof PackMessagesSchema>;
