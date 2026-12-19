import type { TopicActivitySource } from '@ferretry/core-asks/contract/v2';
import { TOPIC_ASK_SQL } from './store/board-db-schema.ts';
import type { BoardDb } from './store/lazy-db.ts';

/** Edges a tree is walked down from its top task, at most (the tree's own depth cap is 64: past it nothing is below). */
export const WALK = 66;

/**
 * How many tasks still run on a topic: the OPEN tasks whose EFFECTIVE topic it is, plus every task of that tree (any lane: closed,
 * dropped or archived too) whose id is in `watches`, the ids of the tasks whose watch is still active (`?2`, a JSON array): a watch
 * keeps probing on a card that has left every open lane, and the topic it hangs on is still in use. Each task counts once.
 *
 * A topic is stored on a top task only and a child reads its top task's, so the walk starts at the top tasks that name the topic (by
 * the ask id alone, `tasks_topic_ask`: the ferret in the key is whoever wrote the topic, which is not always the ferret that raised
 * it) and goes down through `tasks_parent`. A top task that is closed, dropped or archived still gives its topic to a child that is
 * open; only the open ones, and the watched ones, are counted. A watch is a task (kind `watch`), so an open one counts either way.
 * A read that fails THROWS, so Asks keeps the topic.
 */
export const OPEN_ON_TOPIC_SQL = `WITH RECURSIVE under(id, n) AS (
    SELECT id, 1 FROM tasks INDEXED BY tasks_topic_ask WHERE ${TOPIC_ASK_SQL} = ?1 AND topic IS NOT NULL
    UNION ALL SELECT t.id, under.n + 1 FROM tasks t JOIN under ON t.parent = under.id WHERE under.n < ${WALK}
  )
  SELECT count(*) AS n FROM under JOIN tasks k ON k.id = under.id
   WHERE (k.archived_at IS NULL AND k.dropped = 0 AND (k.category IS NULL OR k.category <> 'closed'))
      OR k.id IN (SELECT value FROM json_each(?2))`;

export function boardTopicActivity(db: Pick<BoardDb, 'read'>): TopicActivitySource {
  return {
    runningOn: async (topic, watches = []) => {
      const answered = await db.read<{ n: number }>(OPEN_ON_TOPIC_SQL, [topic, JSON.stringify(watches)]);
      if (!answered.ok) throw new Error(`the board could not count the tasks on ${topic}: ${answered.error.kind}`);
      return answered.value[0]?.n ?? 0;
    },
  };
}
