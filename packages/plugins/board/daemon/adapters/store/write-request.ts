/**
 * The small values a board write is made of (Work wiring E5 split from `sqlite-task-store.ts`, which only calls them): the
 * request row that names a write, the outbox rows its effects become, and the statement that takes a counter's next number.
 */
import { requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
import type { BoardEffect, WriteStamp } from '../../lib/board/index.ts';
import { INSERT_COUNTER_SQL } from './board-db-sql.ts';

/** The request row of a stamped write: its small answer (the card id and the version it reached), never the card. */
export const stampOf = (stamp: WriteStamp, answer: { readonly id: string; readonly version: number }) => ({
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
