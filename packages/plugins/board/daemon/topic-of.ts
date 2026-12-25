import type { AskRef, Task } from '../contract/index.ts';
import { BoardIndex } from './lib/board/graph.ts';
import type { BoardStore } from './lib/board/index.ts';
import { effectiveTopicOf } from './lib/work/view-facts.ts';

const MAX_TOPIC_DEPTH = 64;

/** The topic a task belongs to, which its TOP task carries: the chain is read up to the top, one point read each. */
export const topicReader =
  (store: Pick<BoardStore, 'get'>, machineId: () => string | undefined) =>
  async (task: Task): Promise<AskRef | null> => {
    const chain: Task[] = [task];
    for (let current = task; current.parent !== null && chain.length < MAX_TOPIC_DEPTH; ) {
      const parent: Task | undefined = await store.get(current.parent.id);
      if (parent === undefined || chain.some(each => each.id === parent.id)) break;
      chain.push(parent);
      current = parent;
    }
    return effectiveTopicOf(task, new BoardIndex(chain, machineId() ?? ''));
  };
