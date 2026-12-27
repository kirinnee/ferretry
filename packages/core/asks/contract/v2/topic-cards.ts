/**
 * THE TOPIC CARDS: one small read of the open topics (`GET /v1/topic-overview`), a card per topic with where it stands and what waits for
 * the owner. No body of any topic is in it. The list's own row (`GET /v1/topics`) stays as it is for older apps; an older daemon has no
 * such address (404 or 400) and the app then draws that list.
 *
 * A READER, so it ignores a key it does not know: a field added later breaks no older app. Strict only for what is written.
 */
import { z } from 'zod';
import { AskIdSchema } from './ids.ts';

/** How many open topics one answer holds. Past it `more` says so, and the order (waiting first) decides which are cut. */
export const TOPIC_CARDS_LIMIT = 200;
/** The longest "where it stands" line, cut at a word. */
export const TOPIC_CARD_LINE = 160;

export const TopicCardSchema = z.object({
  /** The AskId, "A12" (the spoken form "T12" is made by the app). */
  id: AskIdSchema,
  title: z.string(),
  /** `status`: the first sentence of the topic's tab of type "status". `premise`: there is none, so the premise stands in (and is never called where it stands). */
  line: z.object({ text: z.string().max(TOPIC_CARD_LINE + 1), kind: z.enum(['status', 'premise']) }).nullable(),
  /** Open items of the topic that wait for the owner now (0: the card shows nothing). */
  waiting: z.number().int().nonnegative(),
  /** Items of the topic closed by the owner's answer (Got it and dismissed are not counted). */
  decisions: z.number().int().nonnegative(),
  /** The instant of the last change of the topic or of what is on it. */
  changedAt: z.string(),
  /** The ferret that leads it (its id alone: the app finds the name as the topic page does), or null for a topic with none. */
  lead: z.object({ id: z.string() }).nullable(),
});
export type TopicCard = z.infer<typeof TopicCardSchema>;

export const TopicCardsSchema = z.object({
  /** Open topics, waiting first, then the newest change; at most {@link TOPIC_CARDS_LIMIT}. */
  cards: z.array(TopicCardSchema),
  /** More topics are open than are here. */
  more: z.boolean(),
  /** The TRUE number of open topics (after `?ferret=`), whatever the cut: the page says this number, never "200+". */
  total: z.number().int().nonnegative(),
  asOf: z.string(),
});
export type TopicCards = z.infer<typeof TopicCardsSchema>;

/** The one address of the read. */
export const TOPIC_CARDS_ROUTE = 'GET /v1/topic-overview';
