import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * TAGS ON A FERRET: short words a person or a ferret puts on a ferret, to find it again and to hold the list to it.
 *
 * - ONE SPELLING: lowercase (NFKC), letters, digits and single hyphens; a space typed between two words is a hyphen. The same
 *   word twice is one tag.
 * - WHO SET IT is stored with each tag: the host itself, which device, or an agent. The same word set by an agent and later by a
 *   person is the person's from then on; the other way round changes nothing, and an agent cannot take a person's tag away.
 *   The wire says only which words an agent set, never which device.
 * - A TAG IS ONE FERRET'S OWN. A helper does not get its lead's tags, and a copy of a ferret (a fork) starts with none.
 * - A TAG GIVES NOBODY ANYTHING: it says nothing of what may be done.
 */

/** The most tags one ferret carries: they ride the live list's row, which is a window. */
export const MAX_FERRET_TAGS = 8;
/** The longest tag. */
export const MAX_FERRET_TAG_LENGTH = 24;

/** A tag in its one spelling, as it is stored and read. */
export const FerretTagSchema = z
  .string()
  .max(MAX_FERRET_TAG_LENGTH, `a tag has at most ${MAX_FERRET_TAG_LENGTH} characters`)
  .regex(
    /^[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*$/u,
    'a tag is made of letters and digits, with single hyphens between them',
  );

/** The tags of a ferret, in the order they were set. A ferret with none has no list, never an empty one. */
export const FerretTagsSchema = z.array(FerretTagSchema).min(1).max(MAX_FERRET_TAGS);

/**
 * The tags as a page READS them, on a ferret and on its row. A list this build cannot read (a later build with another bound) is
 * no tags, never a ferret that is missing from the list: the bounds hold where a tag is set and stored.
 */
export const ReadFerretTagsSchema = FerretTagsSchema.optional().catch(undefined);

/** One stored tag: the word, who set it, and when. */
export const StoredFerretTagSchema = z.intersection(
  z.object({ tag: FerretTagSchema, at: InstantSchema }),
  z.discriminatedUnion('by', [
    z.object({ by: z.literal('host') }),
    z.object({ by: z.literal('device'), device: z.string().min(1) }),
    /** An agent; `ferret` is absent when the caller was one with no ferret behind it. */
    z.object({ by: z.literal('agent'), ferret: z.string().min(1).optional() }),
  ]),
);
export type StoredFerretTag = z.infer<typeof StoredFerretTagSchema>;

/** The body of `state/ferrets/tags.json`: ferret id → its tags (the port stamps `format: 1`). A ferret with none has no entry. */
export const FerretTagsDocumentSchema = z.strictObject({
  ferrets: z.record(z.string().min(1), z.array(StoredFerretTagSchema).min(1).max(MAX_FERRET_TAGS)),
});
export type FerretTagsDocument = z.infer<typeof FerretTagsDocumentSchema>;
