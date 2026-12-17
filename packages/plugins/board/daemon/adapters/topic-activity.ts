import type { TopicActivitySource } from '@ferretry/core-asks/contract/v2';
import { topicKey } from '../../contract/index.ts';
import type { BoardDb } from './store/lazy-db.ts';

/**
 * How many of a topic's tasks are still open: the top tasks whose `topic` column is the ask's key (`<ferret>/<ask id>`) that are not
 * closed, dropped or archived. One count on `tasks_topic`, nothing read. Asks asks this when it decides whether a topic may be
 * archived ("only if no task still runs on it"); a read that fails THROWS, so Asks keeps the topic.
 */
export const OPEN_ON_TOPIC_SQL = `SELECT count(*) AS n FROM tasks INDEXED BY tasks_topic
   WHERE topic = ? AND archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed') LIMIT 1`;

export function boardTopicActivity(db: Pick<BoardDb, 'read'>): TopicActivitySource {
  return {
    runningOn: async topic => {
      const answered = await db.read<{ n: number }>(OPEN_ON_TOPIC_SQL, [topicKey(topic)]);
      if (!answered.ok) throw new Error(`the board could not count the tasks on ${topic.id}: ${answered.error.kind}`);
      return answered.value[0]?.n ?? 0;
    },
  };
}
