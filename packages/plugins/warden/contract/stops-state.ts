/**
 * The Warden's open points of "every stop needs somebody who takes it over" as they are kept on disk (`state/warden/stops.json`):
 * one point per stop, pause or close, written BEFORE the act so a crash between the act and the message loses nothing. The shapes a
 * plugin and a ferret see are in `./stops.ts`; this file is only what the Warden remembers between sweeps and restarts.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import {
  NeedsOwnerWhySchema,
  STOP_MAX_STEPS,
  StopNumberSchema,
  StopOutcomeSchema,
  StopParentStateSchema,
  StopSchema,
  StopStateSchema,
  StopTakerSchema,
} from './stops.ts';

/** One parent that was asked: who, and WHEN (the step of its ten minutes is counted from this). */
const StopAskedSchema = z.strictObject({
  ferret: FerretIdSchema,
  name: z.string().min(1).max(80),
  at: InstantSchema,
  /** The asked one said "this needs the owner" (--needs-owner): the stop goes UP to the next, and to the owner only when none is left. */
  passedUp: z
    .strictObject({ words: z.string().min(1).max(500), amountUsd: z.number().positive().finite().optional() })
    .optional(),
});
export type StopAsked = z.infer<typeof StopAskedSchema>;

/** One parent the ladder passed over at once (it could not be asked), and why. */
const StopPassedOverSchema = z.strictObject({
  name: z.string().min(1).max(80),
  state: StopParentStateSchema.exclude(['ready']),
});

export const StopPointSchema = z.strictObject({
  /** The number the ack names; never used again, also not after a restart. */
  number: StopNumberSchema,
  stop: StopSchema,
  openedAt: InstantSchema,
  state: StopStateSchema,
  asked: z.array(StopAskedSchema).max(STOP_MAX_STEPS),
  /** The parents passed over without being asked (ended, at their limit, waiting, stopped, in the same stop). */
  passedOver: z.array(StopPassedOverSchema).max(10).optional(),
  by: StopTakerSchema.optional(),
  byName: z.string().min(1).max(80).optional(),
  words: z.string().min(1).max(500).optional(),
  at: InstantSchema.optional(),
  outcome: StopOutcomeSchema.optional(),
  amountUsd: z.number().positive().finite().optional(),
  needsOwner: NeedsOwnerWhySchema.optional(),
  settled: z.string().min(1).max(200).optional(),
  /** When the point was settled or acked: old ones are forgotten after a while (the number still is never used again). */
  closedAt: InstantSchema.optional(),
  /** The events were sent: `warden.stop-acked` / `warden.stop-needs-owner`, each once. */
  ackedSent: z.literal(true).optional(),
  needsOwnerSent: z.literal(true).optional(),
  /** How many looks of the ladder found the plugin's own card (`ownerCard`) not open after the event. */
  cardLooks: z.number().int().nonnegative().optional(),
  /** Every ferret of the stop was seen stopped: only then does a start again count as taking it over. */
  sawStopped: z.literal(true).optional(),
  /** The point is on the owner's one joint item. */
  listed: z.literal(true).optional(),
});
export type StopPoint = z.infer<typeof StopPointSchema>;

export const StopsFileSchema = z.strictObject({
  format: z.literal(1),
  /** The number the next open point gets. */
  next: z.number().int().positive(),
  points: z.record(z.string(), StopPointSchema),
});
export type StopsFile = z.infer<typeof StopsFileSchema>;

export const EMPTY_STOPS: StopsFile = { format: 1, next: 1, points: {} };
