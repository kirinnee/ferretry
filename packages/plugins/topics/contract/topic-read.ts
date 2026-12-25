/**
 * A TOPIC AS AN APP READS IT (`GET /v1/topics/:id`), parsed at the boundary: the topic's words, its pages and the items on it. The page of
 * this plugin and the Agenda's item page (a `from-topic` tab) both read it, so its shape and the two reads are here, once. Pure over a
 * `call` by route key: no client, no React.
 */
import { TopicBodySchema, type TopicReadView, TopicReadSchema, topicChanges } from '@ferretry/core-asks/contract/v2';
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
