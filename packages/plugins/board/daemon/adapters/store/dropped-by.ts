/**
 * WHO DROPPED A TASK, kept for good: one row of `card_links` under a key that is no task's (`dropped-by:F8`), written in the SAME mutation as the drop, so
 * no write of the task, which replaces the rows of its own id, takes it away, and the story of the task (a window: after some notes the drop is not in it
 * any more) does not have to hold it. It is no table of its own on purpose (an older build opens a file with a table it does not know as none of it);
 * a build that does not know the row reads the drop as before and never looks at it. The one column that holds a document in this table is `state_at`
 * of the merges, so the row holds only plain words:
 *
 *   card_id `dropped-by:F8` · kind `dropped-by` · ref who dropped (`owner`, `daemon`, or the ferret's id) · state `stands` · state_at the instant of the drop
 *
 * It counts only while the task still has THAT drop (`state_at` equals the instant the task's drop carries): a task brought back and dropped again by
 * another writes a new row, and the old one never speaks for the new drop.
 */
import type { TaskEvent } from '../../../contract/index.ts';
import type { Statement } from '@ferretry/kernel/worker-db';
import type { DroppedBy } from '../../lib/board/ports.ts';
import { INSERT_LINK_SQL } from './board-db-sql.ts';

const KEY = 'dropped-by:';
const KIND = 'dropped-by';

/** The key a task's drop is kept under. */
export const droppedByKey = (id: string): string => `${KEY}${id}`;

const refOf = (actor: TaskEvent['actor']): string =>
  actor.kind === 'owner' ? 'owner' : actor.kind === 'ferret' ? actor.ferret : 'daemon';

/** The statements that keep who dropped the task, for each `dropped` event this write adds. */
export const droppedByStatements = (id: string, added: readonly TaskEvent[]): readonly Statement[] =>
  added.flatMap(event =>
    event.type !== 'dropped'
      ? []
      : [
          { sql: 'DELETE FROM card_links WHERE card_id = ?', params: [droppedByKey(id)] },
          {
            sql: INSERT_LINK_SQL,
            params: [droppedByKey(id), KIND, refOf(event.actor), 'stands', event.at],
            expectChanges: 1,
          },
        ],
  );

/** Who dropped the task NOW: the row, only while it is of the drop the task wears. `?1` the task, `?2` the key. */
export const DROPPED_BY_SQL = `SELECT l.ref AS ref FROM card_links l JOIN tasks t ON t.id = ?1
  WHERE l.card_id = ?2 AND l.kind = '${KIND}' AND l.state_at = json_extract(t.body, '$.dropped.at') LIMIT 1`;

/** The stored words as who dropped it. */
export const droppedByOf = (ref: string): DroppedBy =>
  ref === 'owner' ? { kind: 'owner' } : ref === 'daemon' ? { kind: 'daemon' } : { kind: 'ferret', ferret: ref };
