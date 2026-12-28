import type { AskRef, Task } from '../contract/index.ts';
import { BoardIndex } from './lib/board/graph.ts';
import { type BoardStore, effectiveAssignee } from './lib/board/index.ts';
import { isOnNamedTopic } from './lib/work/threads.ts';
import { effectiveTopicOf } from './lib/work/view-facts.ts';

const MAX_TOPIC_DEPTH = 64;

/** The topic a task belongs to, which its TOP task carries: the chain is read up to the top, one point read each. */
export const topicReader =
  (store: Pick<BoardStore, 'get'>, machineId: () => string | undefined) =>
  async (task: Task): Promise<AskRef | null> =>
    effectiveTopicOf(task, new BoardIndex(await chainAbove(store, task), machineId() ?? ''));

/**
 * The ferret a task's helpers start under: the lead of its topic. On a topic the owner named for a task of another ferret it is the ferret that has the TASK: the topic's
 * lead was told nothing of it.
 */
export const leadReader =
  (store: Pick<BoardStore, 'get'>, machineId: () => string | undefined) =>
  async (task: Task): Promise<string | undefined> => {
    const chain = await chainAbove(store, task);
    const top = chain.at(-1) ?? task;
    return isOnNamedTopic(top)
      ? effectiveAssignee(top)
      : effectiveTopicOf(task, new BoardIndex(chain, machineId() ?? ''))?.ferret;
  };

/** The task and every task above it, the top one last. */
const chainAbove = async (store: Pick<BoardStore, 'get'>, task: Task): Promise<readonly Task[]> => {
  const chain: Task[] = [task];
  for (let current = task; current.parent !== null && chain.length < MAX_TOPIC_DEPTH; ) {
    const parent: Task | undefined = await store.get(current.parent.id);
    if (parent === undefined || chain.some(each => each.id === parent.id)) break;
    chain.push(parent);
    current = parent;
  }
  return chain;
};
