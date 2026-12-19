/**
 * The statements and rows every task write of the board's store is made of: the request row (a stamped write's small
 * answer, or the daemon's own deterministic key), the outbox rows, the counter move, one row per history entry and the
 * link rows. They are pure: a write assembles them into ONE mutation (`sqlite-task-store.ts`, `task-write.ts`).
 */
import type { TaskEvent } from '../../../contract/index.ts';
import { requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
import { BoardError, type BoardEffect, type WriteStamp } from '../../lib/board/index.ts';
import { INSERT_COUNTER_SQL, INSERT_EVENT_SQL, INSERT_LINK_SQL } from './board-db-sql.ts';
import { eventParams, type LinkRow } from './card-rows.ts';

/** The request row of a stamped write: its small answer (the card id, the version it reached and the write's own answer). */
export const stampOf = (
  stamp: WriteStamp,
  answer: { readonly id: string; readonly version: number; readonly answer?: unknown },
) => ({
  caller: stamp.caller,
  requestId: stamp.requestId,
  digest: stamp.digest,
  result: JSON.stringify(answer),
});

/** A request the store makes for itself: its id is deterministic (what it does, to which card, from which version). */
export const self = (key: string) => ({
  caller: SELF_CALLER,
  requestId: key,
  digest: requestDigest({ key }),
  result: 'null',
});

export const staleError = (): BoardError =>
  new BoardError(
    'version-conflict',
    'the task changed while you were writing it; read it again and retry (nothing was written)',
  );

export const outboxOf = (effects: readonly BoardEffect[] | undefined) =>
  (effects ?? []).map(effect => ({
    effectId: effect.effectId,
    kind: effect.kind,
    payload: JSON.stringify(effect.payload ?? null),
  }));

/** Takes the counter's next number: the row is created at 2 for the first id, else moved on from the number just read. */
export const counterStatement = (prefix: string, next: number) =>
  next === 1
    ? { sql: INSERT_COUNTER_SQL, params: [prefix, 2], expectChanges: 1 }
    : {
        sql: 'UPDATE counters SET next = next + 1 WHERE prefix = ? AND next = ?',
        params: [prefix, next],
        expectChanges: 1,
      };

export const eventStatement = (id: string) => (event: TaskEvent) => ({
  sql: INSERT_EVENT_SQL,
  params: eventParams(id, event),
  expectChanges: 1,
});

export const linkStatements = (id: string, rows: readonly LinkRow[]) => [
  { sql: 'DELETE FROM card_links WHERE card_id = ?', params: [id] },
  ...rows.map(row => ({
    sql: INSERT_LINK_SQL,
    params: row,
  })),
];
