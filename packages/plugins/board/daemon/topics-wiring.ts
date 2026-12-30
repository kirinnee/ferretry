/**
 * What Board assembles for topics, kept out of `wiring.ts` (a hot, oversize composition root): the topic service (Work wiring E7b),
 * and what Board does for Asks' topics (E7a): the count of tasks that still run on a topic, and the wake of an archived topic when a
 * card is put on it or a watch starts on a card.
 */
import { AskIdSchema, type AskRef, type AsksApiV2, type TopicActivitySource } from '@ferretry/core-asks/contract/v2';
import { type BoardChangedEvent, MAX_TOPIC_TASKS, type TaskId } from '../contract/index.ts';
import { allRows } from './adapters/asks.ts';
import { type NamedTopicsPorts, NamedTopicsService } from './lib/work/named-topics-service.ts';
import type { BoardStore } from './lib/board/index.ts';
import { AsksTopics } from './adapters/topics-asks.ts';
import { TopicTreeRows } from './adapters/store/topic-tree.ts';
import { boardTopicActivity } from './adapters/topic-activity.ts';
import type { BoardDb } from './adapters/store/lazy-db.ts';
import { TopicsService, type TopicsDeps } from './lib/work/topics-service.ts';

/** Builds the board's topic service (Work wiring E7b) from what the board assembly already holds. */
export const assembleTopics = (input: {
  readonly asks: Pick<AsksApiV2, 'find' | 'readTopic' | 'readAgenda'>;
  readonly db: Pick<BoardDb, 'read'>;
  readonly store: TopicsDeps['store'];
  readonly names: TopicsDeps['names'];
  readonly changed: (event: BoardChangedEvent) => void;
  readonly clock: TopicsDeps['clock'];
  readonly machineId: TopicsDeps['machineId'];
  readonly diagnostics: TopicsDeps['diagnostics'];
}): TopicsService =>
  new TopicsService({
    asks: new AsksTopics(input.asks),
    rows: new TopicTreeRows(input.db),
    store: input.store,
    names: input.names,
    changed: input.changed,
    clock: input.clock,
    machineId: input.machineId,
    diagnostics: input.diagnostics,
  });

export interface BoardTopics {
  /** What still runs on a topic, for Asks' pruning (`topic.activity:board`). */
  readonly activity: TopicActivitySource;
  /** `board.task-work-started`: something now works on this task, so the topic it hangs on is brought back if it was archived. Never rejects. */
  readonly workStarted: (task: TaskId) => Promise<void>;
}

/** A card put on a topic wakes it (an archived topic is open again); an Asks without topics has nothing to wake. */
export const topicAttached =
  (asks: Pick<AsksApiV2, 'touchTopic'>) =>
  async (topic: string): Promise<void> =>
    await asks.touchTopic?.(topic as AskRef);

/** The open topics a ferret did not raise (`fy task triage --topic`). A topic's projects are read off the tasks on it. */
export const namedTopics = (
  db: Pick<BoardDb, 'read'>,
  store: Pick<BoardStore, 'many'>,
  {
    asks,
    ...needs
  }: Pick<NamedTopicsPorts, 'ownerFor' | 'projectOf'> & {
    readonly asks: Pick<AsksApiV2, 'find' | 'readTopic' | 'topicsJoinedAll'>;
  },
): NamedTopicsService => {
  const rows = new TopicTreeRows(db);
  return new NamedTopicsService({
    ...needs,
    // The project's own approvals topic is the Board's: nobody puts a task there by name.
    open: async () =>
      (await allRows(asks, { type: ['topic'], state: ['open'] })).filter(row => row.raisedBy !== 'daemon'),
    leadOf: async topic => (await asks.readTopic?.(AskIdSchema.parse(topic)))?.lead ?? undefined,
    projectsOn: async topic =>
      new Set(
        (
          await store.many(
            await rows.idsOn((await asks.topicsJoinedAll?.(AskIdSchema.parse(topic))) ?? [topic], MAX_TOPIC_TASKS),
          )
        ).map(task => task.projectId),
      ),
  });
};

export const topicsWiring = (
  db: Pick<BoardDb, 'read'>,
  store: { readonly wakeTopicOf: (id: TaskId) => Promise<void> },
): BoardTopics => ({
  activity: boardTopicActivity(db),
  workStarted: async task => await store.wakeTopicOf(task),
});
