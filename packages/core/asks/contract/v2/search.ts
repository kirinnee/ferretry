/**
 * Searching the agenda (Work wiring E22): the CANDIDATES of a word search, from the store's full-text index.
 *
 * The index finds asks whose stored text holds the words, in a bounded read. What the answer carries is the text AFTER the vault
 * masked it, and an ask whose masked text no longer holds the words is dropped, so a search is no way to ask the vault a secret
 * one character at a time. An ask is searched by its title, its why, recommendation, how-to-resolve and context, and its tabs.
 */
import { z } from 'zod';
import type { AskRow } from './find.ts';

/** The most candidates one search returns. */
export const ASK_SEARCH_MAX_CANDIDATES = 300;

export const AskSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  /** Only asks still open. */
  open: z.boolean().default(false),
  /** Closed asks last touched before this instant are left out. */
  closedSince: z.string().min(1).max(40).optional(),
  /** Only this agenda item (by its id, `A12`): a topic is an agenda item. */
  topic: z
    .string()
    .regex(/^A[1-9][0-9]{0,8}$/u)
    .optional(),
  limit: z.number().int().min(1).max(ASK_SEARCH_MAX_CANDIDATES).default(20),
});
export type AskSearchQuery = z.input<typeof AskSearchQuerySchema>;
export type AskSearchParsed = z.output<typeof AskSearchQuerySchema>;

/** One candidate: the ask's summary row and the masked text it was found by (body and tabs are cut short). */
export interface AskSearchHit {
  readonly ask: AskRow;
  readonly body: string;
  readonly tabs: string;
}

export interface AskSearchAnswer {
  /** Best match first. */
  readonly hits: readonly AskSearchHit[];
  /** How many asks match (a count that stops at 1,000). */
  readonly total: number;
  /** More match than `hits` holds, or the read ran out of its time. */
  readonly more: boolean;
}
