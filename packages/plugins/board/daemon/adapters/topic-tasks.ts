import { TOPIC_ASK_SQL } from './store/board-db-schema.ts';
import type { BoardDb } from './store/lazy-db.ts';

/** Edges a tree is walked down from its top task, at most (the tree's own depth cap is 64: past it nothing is below). */
const WALK = 66;

/**
 * The ids of the tasks on a topic: the top tasks that name it (by the ask id alone, `tasks_topic_ask`: the ferret in the key is
 * whoever wrote the topic) and every task below them, any lane and any state but an archived one. A child reads its top task's
 * topic, so the walk goes down `tasks_parent`. `?2` is the cap plus one, so the caller can tell a topic that holds more.
 */
const TOPIC_TASK_IDS_SQL = `WITH RECURSIVE under(id, n) AS (
    SELECT id, 1 FROM tasks INDEXED BY tasks_topic_ask WHERE ${TOPIC_ASK_SQL} = ?1 AND topic IS NOT NULL
    UNION ALL SELECT t.id, under.n + 1 FROM tasks t JOIN under ON t.parent = under.id WHERE under.n < ${WALK}
  )
  SELECT k.id AS id FROM tasks k WHERE k.archived_at IS NULL AND k.id IN (SELECT id FROM under) ORDER BY k.id LIMIT ?2`;

export interface TopicTaskIds {
  /** At most `limit` ids, in id order. A read that fails THROWS (the route answers 503), never an empty topic. */
  readonly ids: (ask: string, limit: number) => Promise<readonly string[]>;
}

export function boardTopicTaskIds(db: Pick<BoardDb, 'read'>): TopicTaskIds {
  return {
    ids: async (ask, limit) => {
      const answered = await db.read<{ id: string }>(TOPIC_TASK_IDS_SQL, [ask, limit]);
      if (!answered.ok) throw new Error(`the board could not list the tasks on ${ask}: ${answered.error.kind}`);
      return answered.value.map(row => row.id);
    },
  };
}
