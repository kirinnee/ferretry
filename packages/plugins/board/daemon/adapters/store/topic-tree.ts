/**
 * Which tasks hang on a topic (Work wiring E7b): the top tasks that name it (found by the ask id alone, as Asks' pruning finds them, the
 * ferret in the key being whoever wrote the topic) and every task below them, whatever its lane. An archived task is out of every live
 * read, and the walk stops at it: what hangs under an archived task is out too, never read as a top task of its own. Bounded: the walk
 * goes down the tree's own depth, and the answer is cut one past `limit`, which is how a read knows it was cut.
 */
import type { TaskId } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';
import { WALK } from '../topic-activity.ts';
import { TOPIC_ASK_SQL } from './board-db-schema.ts';
import type { BoardDb } from './lazy-db.ts';

const TOPIC_TREE_SQL = `WITH RECURSIVE under(id, n) AS (
    SELECT id, 1 FROM tasks INDEXED BY tasks_topic_ask WHERE ${TOPIC_ASK_SQL} IN (SELECT value FROM json_each(?1)) AND topic IS NOT NULL AND archived_at IS NULL
    UNION ALL SELECT t.id, under.n + 1 FROM tasks t JOIN under ON t.parent = under.id
      WHERE under.n < ${WALK} AND t.archived_at IS NULL
  )
  SELECT DISTINCT id FROM under ORDER BY id LIMIT ?2`;

export class TopicTreeRows {
  constructor(private readonly db: Pick<BoardDb, 'read'>) {}

  /** The ids of the tasks on the topics (a topic and those joined into it), at most `limit` and one more when there are more (the caller cuts it and says so). */
  async idsOn(topicAskIds: readonly string[], limit: number): Promise<readonly TaskId[]> {
    const rows = await this.db.read<{ id: TaskId }>(TOPIC_TREE_SQL, [JSON.stringify(topicAskIds), limit + 1]);
    if (!rows.ok)
      throw BoardUnavailableError.fromFailure(rows.error, `the tasks on ${topicAskIds.join(', ')} could not be read`);
    return rows.value.map(row => row.id);
  }
}
