/**
 * What Board does for Asks' topics (Work wiring E7a), kept out of `wiring.ts` (a hot, oversize composition root): the count of
 * tasks that still run on a topic, the wake of an archived topic when a card is put on it or a watch starts on a card.
 */
import type { AskRef, AsksApiV2, TopicActivitySource } from '@ferretry/core-asks/contract/v2';
import type { TaskId } from '../contract/index.ts';
import { boardTopicActivity } from './adapters/topic-activity.ts';
import type { BoardDb } from './adapters/store/lazy-db.ts';

export interface BoardTopics {
  /** What still runs on a topic, for Asks' pruning (`topic.activity:board`). */
  readonly activity: TopicActivitySource;
  /** `loops.v1.watch-started`: a watch now runs on this task, so the topic it hangs on is brought back if it was archived. Never rejects. */
  readonly watchStarted: (task: TaskId) => Promise<void>;
}

/** A card put on a topic wakes it (an archived topic is open again); an Asks without topics has nothing to wake. */
export const topicAttached =
  (asks: Pick<AsksApiV2, 'touchTopic'>) =>
  async (topic: string): Promise<void> =>
    await asks.touchTopic?.(topic as AskRef);

export const topicsWiring = (
  db: Pick<BoardDb, 'read'>,
  store: { readonly wakeTopicOf: (id: TaskId) => Promise<void> },
): BoardTopics => ({
  activity: boardTopicActivity(db),
  watchStarted: async task => await store.wakeTopicOf(task),
});
