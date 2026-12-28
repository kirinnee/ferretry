/**
 * THE TWO READS OF A TOPIC'S PAGE (`GET /v1/topics/:id` and the version before it), parsed at the boundary in Asks' own shapes. Pure over a
 * `call` by route key: no client, no React.
 */
import {
  TopicBodySchema,
  type TopicCards,
  TopicCardsSchema,
  type TopicReadView,
  TopicReadSchema,
  topicChanges,
} from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';

const TOPIC_ONE = 'GET /v1/topics/:id';
const TOPIC_PREVIOUS = 'GET /v1/topics/:id/previous';
const TOPIC_CARDS = 'GET /v1/topic-overview';

/** The slice of a machine's client these reads call through. */
export interface TopicCall {
  readonly call: (
    route: string,
    init?: { readonly params?: Record<string, string>; readonly query?: Record<string, string> },
  ) => Promise<unknown>;
}

/**
 * The shapes of a topic and its items are Asks' (`@ferretry/core-asks/contract/v2`): the Agenda reads the same ones and neither plugin names
 * the other. They are handed on here so the files of this plugin keep one place to import them from.
 */
export {
  AgendaSummaryReadSchema,
  type AgendaSummaryRead,
  isWaiting,
  type MoreOpen,
  type PageTab,
  type TopicReadView,
} from '@ferretry/core-asks/contract/v2';

export const readTopic = async (client: TopicCall, id: string): Promise<TopicReadView> =>
  TopicReadSchema.parse(await client.call(TOPIC_ONE, { params: { id } }));

// ─── the version before the last rewrite ────────────────────────────────────────────────────────────────────────

const DocumentSchema = TopicBodySchema.loose();
const GoalSchema = z.string().optional();
const CurrentSchema = z.object({
  etag: z.string(),
  goal: GoalSchema,
  previous: z.object({ etag: z.string(), at: z.string() }).optional(),
  topic: DocumentSchema,
});
const PreviousSchema = z.object({
  etag: z.string(),
  of: z.string(),
  at: z.string(),
  goal: GoalSchema,
  topic: DocumentSchema,
});

/** The topic's words now and before its last whole write, and which parts differ (Asks' rule): what "What changed" compares. */
export const topicVersions = (client: TopicCall, id: string) => {
  const params = { id };
  return {
    current: async () => {
      const read = CurrentSchema.parse(await client.call(TOPIC_ONE, { params }));
      return { etag: read.etag, previous: read.previous, document: { ...read.topic, goal: read.goal } };
    },
    previous: async () => {
      const read = PreviousSchema.parse(await client.call(TOPIC_PREVIOUS, { params }));
      return { of: read.of, at: read.at, document: { ...read.topic, goal: read.goal } };
    },
    changes: topicChanges,
  };
};

// ─── the cards of the open topics ────────────────────────────────────────────────────────────────────────────────

/**
 * The open topics as cards (`GET /v1/topic-overview`, Asks' shape): one small read with no topic body. An OLDER daemon has no such address
 * and answers 404 or 400 THERE: that is `undefined` (the page then draws today's list), and only for this address. Any other failure is
 * thrown, so a failed read is never an empty list. `ferret` asks for that session's own topics (it leads or raised them).
 */
export const readTopicCards = async (client: TopicCall, ferret?: string): Promise<TopicCards | undefined> => {
  let answer: unknown;
  try {
    answer = await client.call(TOPIC_CARDS, ferret === undefined ? {} : { query: { ferret } });
  } catch (failure) {
    const status =
      typeof failure === 'object' && failure !== null ? (failure as { status?: unknown }).status : undefined;
    if (status === 404 || status === 400) return undefined;
    throw failure;
  }
  return TopicCardsSchema.parse(answer);
};
