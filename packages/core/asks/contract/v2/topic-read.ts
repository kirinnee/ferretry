/**
 * A TOPIC AS AN APP READS IT (the answer of Asks' `GET /v1/topics/:id`), written once for every plugin that draws a part of it: the topic's
 * words, its pages and the items on it. The shapes are Asks' (the daemon's own); the Topics plugin draws the page and the Agenda draws
 * its items, and neither names the other, so both import the shape from here. No route key lives here: each plugin spells the routes it
 * calls through its own client.
 */
import { z } from 'zod';
import { AskIdSchema } from './ids.ts';
import { ClosedCursorSchema, TopicBodySchema } from './topics.ts';

/** An item as a list of a topic's items gives it. */
export const AgendaSummaryReadSchema = z.object({
  id: AskIdSchema,
  title: z.string(),
  state: z.string(),
  waiting: z.string(),
  action: z.enum(['got-it', 'later', 'choice', 'form']),
  urgency: z.number().int(),
  at: z.string(),
  /** When it ended; absent while it is open. */
  closedAt: z.string().optional(),
  /** Why it closed without an answer (approved, refused, withdrawn…); absent while open and for an answered one. */
  closeReason: z.string().optional(),
  /** The ferret whose item it is; absent when none made it. */
  whose: z.string().optional(),
});
export type AgendaSummaryRead = z.infer<typeof AgendaSummaryReadSchema>;

export const TopicReadSchema = z.object({
  id: AskIdSchema,
  etag: z.string(),
  state: z.enum(['open', 'archived']),
  lead: z.string().optional(),
  /** Set on a topic that was joined into another and still counts: the topic its number now leads to (the END of the chain). Its own words stay whole here. */
  joinedInto: AskIdSchema.optional(),
  /** What the topic is for; absent when it has none, and from a daemon of before. */
  goal: z.string().optional(),
  topic: TopicBodySchema,
  agendas: z.array(AgendaSummaryReadSchema),
  /** When the topic last changed: its own write, or the last change of an item it lists (a rewrite, a new round, an answer). */
  updatedAt: z.string(),
  /** Where the closed items go on from (a place in the order the Log shows them: when it ended, then its id). */
  moreClosed: ClosedCursorSchema.optional(),
});
export type TopicReadView = z.infer<typeof TopicReadSchema>;

/** The part of a topic's page that is drawn: the daemon's own shape, nothing added. */
export interface PageTab {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly body: string;
}

/**
 * Whether open items of the topic may be missing from what was read: `reading` while the rest comes, `cut` when it could not all be read,
 * `none` when every open one is there.
 */
export type MoreOpen = 'none' | 'reading' | 'cut';

/** An item waits on the owner while it is open, not parked (a Later reply snoozes it until its time) and not asleep ({@link isTold}). */
export const isWaiting = (agenda: AgendaSummaryRead): boolean =>
  agenda.state === 'open' && agenda.waiting !== 'snoozed' && !isTold(agenda);

/** An item the owner answered that sleeps with new words of its ferret on it: nothing is asked, so it is shown apart and never counted. */
export const isTold = (agenda: AgendaSummaryRead): boolean => agenda.state === 'open' && agenda.waiting === 'ferret';
