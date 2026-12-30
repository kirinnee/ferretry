import type { TaskId } from '../../../../contract/index.ts';
import type { OpenTaskAsk, TaskAskReader } from '../ask-links.ts';

/**
 * The open questions about a task that was joined stand on the task that goes on: nothing is written into Asks for it, the number they name is
 * followed when they are read. Only for what a page shows and counts: whether an answer builds, moves or approves a task never goes by this.
 */
export const followingAsks = (
  asks: TaskAskReader,
  ends: () => Promise<ReadonlyMap<TaskId, TaskId>>,
): TaskAskReader => ({
  mentioned: async (): Promise<readonly OpenTaskAsk[]> => {
    const [found, to] = await Promise.all([asks.mentioned(), ends()]);
    return to.size === 0 ? found : found.map(item => ({ ...item, cardId: to.get(item.cardId) ?? item.cardId }));
  },
});
