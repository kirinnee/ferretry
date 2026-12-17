/**
 * The owner's mark "allowed for automatic moves" on a login: the three shapes it takes on the wire, kept out of
 * `wire.ts` so that file stays under its declared size. The Warden moves a ferret between two logins by itself only
 * when BOTH carry the mark (`docs/auto-moves.md`).
 */
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * The mark in a login's file (absent or `false`: unmarked). Turning it on loosens what the Warden may do, so an edit by
 * anyone but the owner is held; turning it off applies at once.
 */
export const AllowAutoMoveFileSchema = z.boolean().optional();

/** The mark on a login's view: `true` when the owner marked it and its file is in effect. Absent: unmarked. */
export const AllowAutoMoveViewSchema = z.literal(true).optional();

/** Mark the login "allowed for automatic moves" (`allowed: true`, a loosening) or take the mark away. */
export const AutoMoveChangeSchema = z.strictObject({
  kind: z.literal('login.auto-move'),
  id: NonEmptyStringSchema,
  allowed: z.boolean(),
});
