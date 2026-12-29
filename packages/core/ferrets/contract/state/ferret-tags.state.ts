import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretTagSchema, MAX_FERRET_TAGS } from '../tags.ts';

/** One stored tag: the word, who set it, and when. */
const StoredFerretTagSchema = z.intersection(
  z.object({ tag: FerretTagSchema, at: InstantSchema }),
  z.discriminatedUnion('by', [
    z.object({ by: z.literal('host') }),
    z.object({ by: z.literal('device'), device: z.string().min(1) }),
    /** An agent; `ferret` is absent when the caller was one with no ferret behind it. */
    z.object({ by: z.literal('agent'), ferret: z.string().min(1).optional() }),
  ]),
);
export type StoredFerretTag = z.infer<typeof StoredFerretTagSchema>;

/** Ferret id → its tags. A ferret with none has no entry. */
const FerretTagsDocumentSchema = z.strictObject({
  ferrets: z.record(z.string().min(1), z.array(StoredFerretTagSchema).min(1).max(MAX_FERRET_TAGS)),
});
export type FerretTagsDocument = z.infer<typeof FerretTagsDocumentSchema>;

/**
 * The tags every ferret carries (`fy tag`): `state/ferrets/tags.json`. A damaged one reads as no tags, and no tag is set or taken
 * until it is mended. Its shape is the daemon's own and no part of the contract: a page reads the tags on the ferret itself.
 */
export const FerretTagsFile = defineState({
  name: 'tags',
  path: 'tags.json',
  store: 'json',
  format: 1,
  schema: FerretTagsDocumentSchema,
  onDamaged: { narrower: 'a damaged tags.json reads as no tags, and no tag is set or taken until it is mended' },
  maxBytes: 4 * 1024 * 1024, // some 5,000 ferrets with every tag full; a tag past it is refused, and what stands stays
  mode: 0o600,
});
