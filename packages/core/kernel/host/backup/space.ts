/**
 * Is there room for a copy, and what is done when there is not — ONE function and one set of sentences, read by the
 * daemon's boot (`before-start.ts`) and by `fy update` before it swaps anything, so they can never disagree.
 *
 * The copy needs its own size, a block per file (small files fill a whole block), and a RESERVE. The reserve is the
 * largest single file plus 64 MB: the first start of the new build may rewrite one database once (an upgrade with a
 * backfill, plus the log it writes meanwhile) and must still have room to write its log and settle.
 */

const MB = 1_000_000;
const BLOCK = 4_096;
const FIXED_RESERVE = 64 * MB;

export interface CopySize {
  readonly files: number;
  readonly bytes: number;
  readonly biggest: number;
}

/** How many bytes the copy and what must stay free beside it take. */
export function spaceNeeded(size: CopySize): number {
  return size.bytes + size.files * BLOCK + size.biggest + FIXED_RESERVE;
}

export type SpaceDecision =
  | { readonly kind: 'room' }
  /** Not enough, but the new build reads and writes the same forms: nothing it does can lose what the old one could read. */
  | { readonly kind: 'without-copy'; readonly note: string }
  | { readonly kind: 'refuse'; readonly sentence: string };

const megabytes = (bytes: number): string => `${Math.ceil(bytes / MB)} MB`;

/** `free` unknown (the disk would not say) counts as room: a copy that then fails for space lands here again. */
export function decideSpace(input: {
  readonly need: number;
  readonly free: number | undefined;
  /** Whether the digest of stored forms equals the last build's record (false when there is no record). */
  readonly sameForms: boolean;
}): SpaceDecision {
  const { need, free, sameForms } = input;
  if (free === undefined || free >= need) return { kind: 'room' };
  if (sameForms)
    return {
      kind: 'without-copy',
      note: `There is not enough room for a copy of your data (${megabytes(need)} needed, ${megabytes(free)} free). This build stores everything in the same forms as the last one, so it started without a copy. Free ${megabytes(need - free)} to get one at the next update.`,
    };
  return {
    kind: 'refuse',
    sentence: `Ferretry saves a copy of your data before a new version starts, and there is not enough room for it: ${megabytes(need)} needed, ${megabytes(free)} free. Free ${megabytes(need - free)} or more, then start again. Nothing was changed.`,
  };
}
