/**
 * The owner's mark "allowed for automatic moves" on a login: the three shapes it takes on the wire, kept out of
 * `wire.ts` so that file stays under its declared size. The Warden moves a ferret between two logins by itself only
 * when BOTH are allowed (`docs/auto-moves.md`). Every login is, until the owner takes one out.
 */
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * The mark in a login's file. Only an explicit `false` takes a login out: absent or `true` is allowed (the default since 29 Dec 2026). Letting one in
 * again loosens what the Warden may do, so an edit by anyone but the owner is held; taking one out applies at once.
 */
export const AllowAutoMoveFileSchema = z.boolean().optional();

/** Whether a login's file lets the Warden move ferrets to and from it by itself. Whether that file is in effect is asked beside it. */
export const allowsAutoMove = (file: { readonly allowAutoMove?: boolean | undefined }): boolean =>
  file.allowAutoMove !== false;

/** The mark on a login's view: `true` when the login is allowed and its file is in effect. Absent: not allowed, or it cannot be proved. */
export const AllowAutoMoveViewSchema = z.literal(true).optional();

/** Let the login in again (`allowed: true`, a loosening) or take it out of the automatic moves. Both are written out, so no build reads them another way. */
export const AutoMoveChangeSchema = z.strictObject({
  kind: z.literal('login.auto-move'),
  id: NonEmptyStringSchema,
  allowed: z.boolean(),
});
