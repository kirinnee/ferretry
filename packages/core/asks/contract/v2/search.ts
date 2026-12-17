/**
 * Searching the agenda (Work wiring E22): the CANDIDATES of a word search, from the store's full-text index.
 *
 * The index finds asks whose stored text holds the words, in a bounded read. What the answer carries is the text AFTER the
 * caller's visibility and projection were applied (a ferret reads a Warden notice as three fixed sentences, or not at all) and
 * the vault masked it, and an ask whose masked text no longer holds the words is dropped, so a search is no way to ask the
 * vault a secret one character at a time. An ask is searched by its title, its why, recommendation, how-to-resolve and
 * context, and its tabs.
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
});
export type AskSearchQuery = z.input<typeof AskSearchQuerySchema>;
export type AskSearchParsed = z.output<typeof AskSearchQuerySchema>;

/** One candidate: the ask's summary row and the masked text it was found by (body and tabs are cut short). */
export interface AskSearchHit {
  readonly ask: AskRow;
  readonly body: string;
  readonly tabs: string;
  /** When the ask was last touched: when it closed, else when it was raised. The one instant the window and the answer both use. */
  readonly updatedAt: string;
}

export interface AskSearchAnswer {
  /** The best match first, in the index's own deterministic order: authorized, masked, and judged on the masked text. */
  readonly hits: readonly AskSearchHit[];
  /** More asks match than the window judged. */
  readonly more: boolean;
  /** A read ran out of the search's time (or found the worker busy): the hits are what was read before, and the rest was not judged. */
  readonly partial: boolean;
}
