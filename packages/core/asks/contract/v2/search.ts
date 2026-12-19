/**
 * Searching the agenda (Work wiring E22): the CANDIDATES of a word search, from the store's full-text index.
 *
 * The index decides what matches, and it holds MASKED text only: the vault masked the whole of every field before it entered the
 * index, so a secret is never in it and nothing is judged at read time. It is asked for the CALLER'S audience: a ferret searches the
 * text a ferret reads (a Warden notice is its three fixed sentences, an ask on a board it may not read is not there at all), the owner
 * and a device the ask whole. What the answer carries is masked text, and a search is no way to ask the vault a secret one character
 * at a time. An ask is searched by its title, its why, recommendation, how-to-resolve and context, and its tabs.
 */
import { z } from 'zod';
import type { AskRow } from './find.ts';

/** The most candidates one search judges: the window every page of a search is cut from. */
export const ASK_SEARCH_MAX_CANDIDATES = 300;

/** The qualified key of a topic: the ferret whose board holds the agenda item, and its id (`lead/A12`). */
export const AskTopicSchema = z
  .string()
  .regex(/^[^\s/]{1,128}\/A[1-9][0-9]{0,8}$/u, 'a topic is <ferret>/<ask id>, as in lead/A12');

export const AskSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  /** Which asks: the open ones, the closed ones (answered, dismissed, archived), or both. */
  state: z.enum(['open', 'closed', 'all']).default('all'),
  /** Closed asks last touched before this instant are left out of the window. */
  closedSince: z.string().min(1).max(40).optional(),
  /** The other side of the window: ONLY the closed asks last touched before `closedSince` (what the window left out). */
  olderOnly: z.boolean().default(false),
  /** An exact ask id (`A12`): found whatever its age (the window never applies), judged and authorized like any other. */
  named: z
    .string()
    .regex(/^A[1-9][0-9]{0,8}$/u)
    .optional(),
  /** Only this agenda item, by its qualified key: the item itself, when it stands on that ferret's board. */
  topic: AskTopicSchema.optional(),
  /** The FERRET asking, when one is: its visibility and projection apply. Absent for the owner and a device, who read every ask whole. */
  caller: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(ASK_SEARCH_MAX_CANDIDATES).default(20),
  /**
   * Read the EXCERPTS of THESE asks: the answer carries, for each, the stretch of its body and of its tabs around the words, cut by the
   * index from masked text (at most 300 characters each). For asks a search already found; judged and authorized like any other search,
   * and the window never applies to an id.
   */
  excerpts: z
    .array(z.string().regex(/^A[1-9][0-9]{0,8}$/u))
    .min(1)
    .max(50)
    .optional(),
});
export type AskSearchQuery = z.input<typeof AskSearchQuerySchema>;
export type AskSearchParsed = z.output<typeof AskSearchQuerySchema>;

/**
 * One candidate: the ask's summary row and, in an `excerpts` read, the masked excerpts of the text it was found by (empty otherwise).
 * Nothing here is cut from stored text: the index is, and it holds masked text only.
 */
export interface AskSearchHit {
  readonly ask: AskRow;
  readonly body: string;
  readonly tabs: string;
  /** When the ask was last touched: when it closed, else when it was raised. The one instant the window and the answer both use. */
  readonly updatedAt: string;
  /** How well the index ranks it: higher is better (BM25 of the words, title above body above tabs). Not comparable with another store's. */
  readonly relevance: number;
  /** The ask is the one an exact id named: it ranks above any text. */
  readonly named?: true;
}

export interface AskSearchAnswer {
  /** The best match first, in the index's own deterministic order: authorized and masked. */
  readonly hits: readonly AskSearchHit[];
  /** More asks match than the window judged. */
  readonly more: boolean;
  /** A read ran out of the search's time (or found the worker busy): the hits are what was read before. */
  readonly partial: boolean;
  /** The index cannot be trusted yet (it is being built, or was made under other secret values and is being made again): there are no hits, and a later search answers. */
  readonly building?: true;
}
