/**
 * The owner's mark "allowed for automatic moves" on a login: the three shapes it takes on the wire, kept out of
 * `wire.ts` so that file stays under its declared size. The Warden moves a ferret between two logins by itself only
 * when BOTH are allowed (`docs/auto-moves.md`). Every login is, until the owner takes one out.
 */
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * The mark in a login's file. Only an explicit `false` takes a login out: absent or `true` is allowed (the default since 29 Dec 2026). Letting one in
 * again, and writing the yes out (it counts at once, and also for a login with another address), loosens what the Warden may do, so an edit by anyone but
 * the owner is held; taking one out applies at once.
 */
export const AllowAutoMoveFileSchema = z.boolean().optional();

/** Whether a login's file lets the Warden move ferrets to and from it by itself. Whether that file is in effect is asked beside it. */
export const allowsAutoMove = (file: { readonly allowAutoMove?: boolean | undefined }): boolean =>
  file.allowAutoMove !== false;

/**
 * What the owner has said about the automatic moves of each login that is allowed: `yes` where its file says so in words, `unset` where nobody said
 * anything. A login that is taken out, or whose file is not in effect, is not in it.
 */
export interface AutoMoveAnswers {
  readonly logins: Readonly<Record<string, 'yes' | 'unset'>>;
  /**
   * Where each of them goes, as its file says it (an address of its own, one among its variables, its Codex provider's); `''` is its maker. A ferret goes
   * by itself only between two that go to the same place.
   */
  readonly addresses: Readonly<Record<string, string>>;
  /**
   * From when (epoch milliseconds) an `unset` login may be moved to and from: one hour after the quiet notice about it stands. Zero on a computer that
   * was set up fresh. Absent: the notice does not stand (yet), so none may.
   */
  readonly from?: number;
  /**
   * The same for the background jobs in the way of a move, where `warden.yaml` says nothing of them: from when the Warden may stop them, one hour after
   * the quiet notice about that. Zero on a computer that was set up fresh. Absent: the notice does not stand (yet), so none may be stopped.
   */
  readonly jobsFrom?: number;
}

/**
 * What the settings say of the background jobs in the way of an automatic move, as far as the owner has to hear of it: a written `no` (they hold it),
 * or nothing (`unset`: they are stopped after so many minutes, the default).
 */
export interface JobsUnderMoves {
  readonly says: 'no' | 'unset';
  readonly minutes: number;
}

/** The mark on a login's view: `true` when the login is allowed and its file is in effect. Absent: not allowed, or it cannot be proved. */
export const AllowAutoMoveViewSchema = z.literal(true).optional();

/** Let the login in again (`allowed: true`, a loosening) or take it out of the automatic moves. Both are written out, so no build reads them another way. */
export const AutoMoveChangeSchema = z.strictObject({
  kind: z.literal('login.auto-move'),
  id: NonEmptyStringSchema,
  allowed: z.boolean(),
});
