/**
 * A TOPIC AS AN APP READS IT (`GET /v1/topics/:id`), parsed at the boundary: the topic's words, its pages and the items on it. The page of
 * this plugin and the Agenda's item page (a `from-topic` tab) both read it, so its shape and the two reads are here, once. Pure over a
 * `call` by route key: no client, no React.
 */
import { AskIdSchema, ClosedCursorSchema, TopicBodySchema, topicChanges } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';

const TOPIC_ONE = 'GET /v1/topics/:id';
const TOPIC_PREVIOUS = 'GET /v1/topics/:id/previous';

/** The slice of a machine's client these reads call through. */
export interface TopicCall {
  readonly call: (
    route: string,
    init?: { readonly params?: Record<string, string>; readonly query?: Record<string, string> },
  ) => Promise<unknown>;
}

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
});
export type AgendaSummaryRead = z.infer<typeof AgendaSummaryReadSchema>;

const TopicReadSchema = z.object({
  id: AskIdSchema,
  etag: z.string(),
  state: z.enum(['open', 'archived']),
  lead: z.string().optional(),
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

/** An item waits on the owner while it is open and not parked (a Later reply snoozes it until its time). */
export const isWaiting = (agenda: AgendaSummaryRead): boolean =>
  agenda.state === 'open' && agenda.waiting !== 'snoozed';

export const readTopic = async (client: TopicCall, id: string): Promise<TopicReadView> =>
  TopicReadSchema.parse(await client.call(TOPIC_ONE, { params: { id } }));

// ─── the version before the last rewrite ────────────────────────────────────────────────────────────────────────

const DocumentSchema = TopicBodySchema.loose();
const CurrentSchema = z.object({
  etag: z.string(),
  previous: z.object({ etag: z.string(), at: z.string() }).optional(),
  topic: DocumentSchema,
});
const PreviousSchema = z.object({ etag: z.string(), of: z.string(), at: z.string(), topic: DocumentSchema });

/** The topic's words now and before its last whole write, and which parts differ (Asks' rule): what "What changed" compares. */
export const topicVersions = (client: TopicCall, id: string) => {
  const params = { id };
  return {
    current: async () => {
      const read = CurrentSchema.parse(await client.call(TOPIC_ONE, { params }));
      return { etag: read.etag, previous: read.previous, document: read.topic };
    },
    previous: async () => {
      const read = PreviousSchema.parse(await client.call(TOPIC_PREVIOUS, { params }));
      return { of: read.of, at: read.at, document: read.topic };
    },
    changes: topicChanges,
  };
};
