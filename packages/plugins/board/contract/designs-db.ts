/**
 * WHERE DESIGNS ARE KEPT: `state/board/designs.sqlite` (the versions and which part belongs to which task) and the parts themselves, one
 * file for each sha-256 under `state/board/designs/`. A database of its own, not more tables in `board.sqlite`: an older Ferretry refuses a
 * database with a table it does not know, so one put there would take the whole board away from a computer that steps back.
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BoardInstantSchema } from './refs.ts';
import { DesignContentSchema, DesignPageIdSchema, DesignWordsSchema } from './work/design.ts';

/** A damaged file never takes the Board with it: every look at a design refuses with a sentence, and a task that has one waits. */
const ONLY_DESIGNS = { narrower: 'no design can be read, each look at one says so, and the rest of the Board goes on' };

export const DesignsDbFile = defineState({
  name: 'designs',
  path: 'designs.sqlite',
  store: 'sqlite',
  format: 1,
  onDamaged: ONLY_DESIGNS,
});

/** The bytes of a page or a picture, named by their sha-256. Written before a version names them, checked against the name when read. */
export const DesignPartsState = defineState({
  name: 'design-parts',
  path: 'designs/*',
  store: 'opaque',
  format: 1,
  onDamaged: ONLY_DESIGNS,
});

/** The most new decisions of one version that are kept in words (the pages hold them all). */
export const MAX_DESIGN_DECISIONS = 40;

/** What a stored version holds beside its state: written once with the version; `words` when it was answered or taken back. */
export const StoredDesignSchema = z.strictObject({
  content: DesignContentSchema,
  /** Why the owner is asked, as it was decided when the version was handed over. */
  reasons: z.array(z.strictObject({ code: z.string().min(1), text: z.string().min(1) })).max(8),
  /** Every decision its pages call new, in the page's own words. */
  decisions: z
    .array(z.strictObject({ page: DesignPageIdSchema, words: z.string().max(400) }))
    .max(MAX_DESIGN_DECISIONS),
  words: DesignWordsSchema.optional(),
  /** Since when it counts: written with the yes, or with the version itself when it needed none. */
  since: BoardInstantSchema.optional(),
});
export type StoredDesign = z.infer<typeof StoredDesignSchema>;
