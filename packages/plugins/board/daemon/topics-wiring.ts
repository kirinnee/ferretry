import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { BoardChangedEvent } from '../contract/index.ts';
import { AsksTopics } from './adapters/topics-asks.ts';
import { TopicTreeRows } from './adapters/store/topic-tree.ts';
import type { BoardDb } from './adapters/store/lazy-db.ts';
import { TopicsService, type TopicsDeps } from './lib/work/topics-service.ts';

/** Builds the board's topic service (Work wiring E7b) from what the board assembly already holds. */
export const assembleTopics = (input: {
  readonly asks: Pick<AsksApiV2, 'find' | 'readTopic' | 'readAgenda'>;
  readonly db: Pick<BoardDb, 'read'>;
  readonly store: TopicsDeps['store'];
  readonly lanes: TopicsDeps['lanes'];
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
    lanes: input.lanes,
    names: input.names,
    changed: input.changed,
    clock: input.clock,
    machineId: input.machineId,
    diagnostics: input.diagnostics,
  });
