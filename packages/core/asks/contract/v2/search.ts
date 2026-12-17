/**
 * Searching the agenda (Work wiring E22): the CANDIDATES of a word search, from the store's full-text index.
 *
 * The index decides what matches, and it is asked for the CALLER'S audience: a ferret searches the text a ferret reads (a Warden
 * notice is its three fixed sentences, an ask on a board it may not read is not there at all), the owner and a device the ask
 * whole. What the answer carries is the text AFTER the vault masked it, and an ask whose masked text no longer holds the words is
 * dropped, so a search is no way to ask the vault a secret one character at a time. An ask is searched by its title, its why,
 * recommendation, how-to-resolve and context, and its tabs.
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
   * Read the texts of THESE asks whole: the answer carries each one's body and tabs masked and uncut (each is bounded by its
   * contract limit), for asks a search already found. Judged and authorized like any other search; the window never applies to an id.
   */
  whole: z
    .array(z.string().regex(/^A[1-9][0-9]{0,8}$/u))
    .min(1)
    .max(50)
    .optional(),
});
export type AskSearchQuery = z.input<typeof AskSearchQuerySchema>;
export type AskSearchParsed = z.output<typeof AskSearchQuerySchema>;

/**
 * One candidate: the ask's summary row and the masked text it was found by. A text too long to travel with a candidate is EMPTY and the
 * hit says `long`: the store never cuts a text (a cut can land inside a secret), a search that is shown it asks for it `whole`.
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
  /** The body or the tabs were too long to travel with the candidate and are empty here; ask for the ask `whole`. */
  readonly long?: true;
  /** Only in a `whole` read: once masked the ask no longer holds the words, so it is not an answer; its body and tabs are empty. */
  readonly gone?: true;
}

export interface AskSearchAnswer {
  /** The best match first, in the index's own deterministic order: authorized, masked, and judged on the masked text. */
  readonly hits: readonly AskSearchHit[];
  /** More asks match than the window judged. */
  readonly more: boolean;
  /** A read ran out of the search's time (or found the worker busy): the hits are what was read before, and the rest was not judged. */
  readonly partial: boolean;
}
