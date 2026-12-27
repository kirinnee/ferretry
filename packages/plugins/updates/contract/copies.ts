/** The copies of the data the updates left, as the routes carry them and as the page says them. */
import { z } from 'zod';

/** `20261227-121100`: when the copy was made, by the computer's own clock. Its only name on the wire: no path leaves the computer. */
const CopyStampSchema = z.string().regex(/^[0-9]{8}-[0-9]{6}$/u);

/** `GET /v1/daemon/update/copies`, and what the deletion answers. */
export const UpdateCopiesViewSchema = z.strictObject({
  /** The newest first. `older` is what the press deletes: never one of the newest three, never the one to go back to. */
  copies: z.array(
    z.strictObject({ stamp: CopyStampSchema, kilobytes: z.number().int().nonnegative(), older: z.boolean() }),
  ),
  /** The copy the way back would take; `null` when none has its programs beside it. */
  back: CopyStampSchema.nullable(),
  /** What a deletion that was cut off left. */
  unfinishedKilobytes: z.number().int().nonnegative(),
  deleting: z.boolean(),
  /** The last deletion could not take everything away. */
  failed: z.boolean(),
});
export type UpdateCopiesView = z.infer<typeof UpdateCopiesViewSchema>;

/** `POST /v1/daemon/update/copies/delete`: exactly the older copies the person was shown. */
export const DeleteUpdateCopiesRequestSchema = z.strictObject({ stamps: z.array(CopyStampSchema).max(1000) });

export const sizeOf = (kilobytes: number): string =>
  kilobytes >= 1024 * 1024
    ? `${(kilobytes / 1024 / 1024).toFixed(1)} GB`
    : `${String(Math.max(1, Math.round(kilobytes / 1024)))} MB`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** "Dec 27, 12:11": the computer's own clock, as its folder is named. */
export const copyDate = (stamp: string): string =>
  `${MONTHS[Number(stamp.slice(4, 6)) - 1] ?? stamp.slice(4, 6)} ${String(Number(stamp.slice(6, 8)))}, ${stamp.slice(9, 11)}:${stamp.slice(11, 13)}`;

/** What the press would delete. */
export function olderCopies(view: UpdateCopiesView): {
  readonly stamps: readonly string[];
  readonly kilobytes: number;
} {
  const older = view.copies.filter(copy => copy.older);
  return {
    stamps: older.map(copy => copy.stamp),
    kilobytes: older.reduce((sum, copy) => sum + copy.kilobytes, view.unfinishedKilobytes),
  };
}

/** "The newest three stay, and the one Ferretry can go back to (Dec 24, 12:11)." */
export function keptWords(view: UpdateCopiesView): string {
  const kept = view.copies.filter(copy => !copy.older);
  const newest = kept.length === 1 ? 'The newest one stays' : `The newest ${kept.length >= 3 ? 'three' : 'two'} stay`;
  if (view.back === null)
    return `${newest}. None of these copies has its old version beside it, so none can be gone back to by itself.`;
  return kept.slice(0, 3).some(copy => copy.stamp === view.back)
    ? `${newest}, and Ferretry can go back to the one of ${copyDate(view.back)}.`
    : `${newest}, and also the one Ferretry can go back to (${copyDate(view.back)}).`;
}

/** "16 copies, 18.1 GB together. Every update keeps one, so you can go back. Nothing deletes them by itself." */
export function copiesWords(view: UpdateCopiesView): string {
  const count = view.copies.length;
  const all = view.copies.reduce((sum, copy) => sum + copy.kilobytes, view.unfinishedKilobytes);
  const many = count === 1 ? '1 copy' : `${String(count)} copies`;
  return `${many}, ${sizeOf(all)}${count > 1 ? ' together' : ''}. Every update keeps one, so you can go back. Nothing deletes them by itself.`;
}
