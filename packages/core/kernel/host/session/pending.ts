/**
 * The records a session has queued for credit, and the one kind that is not a record yet: an answer's parts that
 * have not been cut.
 */

import type { AnswerCursor } from './wire/answer.ts';

/**
 * One record waiting for credit. `payload` marks a stream's payload, the one kind a close may discard; `part`
 * a later part of an answer, not counted on its own; `permit` the final check asked inside `next()`.
 * `lazy` is an answer's records not cut yet: its `plaintext` is empty, and the record is cut, at the size this
 * session's link has proved, when it reaches the head of the queue with credit to go (`cutHead`).
 */
export interface PendingRecord {
  readonly plaintext: Uint8Array;
  readonly payload: boolean;
  readonly part?: true;
  readonly permit?: () => boolean;
  /** When the permit says no: drop THIS record, run this, and carry on (a denial that belongs to one thing the stream shows). */
  readonly onDenied?: () => void;
  readonly lazy?: AnswerCursor;
}

export const wholeRecords = (waiting: readonly PendingRecord[]): number =>
  waiting.reduce((count, record) => (record.payload || record.part === true ? count : count + 1), 0);

/** An answer's records, still to be cut. `part` is set for every one but the answer's first. */
export const lazyRecord = (lazy: AnswerCursor, part?: true): PendingRecord => ({
  plaintext: new Uint8Array(0),
  payload: false,
  ...(part === undefined ? {} : { part }),
  lazy,
});

/**
 * The record at the head of `waiting`, cut now when it is an answer not yet cut: at `partBytes`, followed by
 * whatever is left of the answer, still uncut and in place. Cutting only when credit lets the record go keeps the
 * size current: it never reflects a link older than the credit that freed it.
 */
export function cutHead(waiting: PendingRecord[], pending: PendingRecord, partBytes: number): PendingRecord {
  const cursor = pending.lazy;
  if (cursor === undefined) return pending;
  const cut: PendingRecord = { ...cursor.next(partBytes), payload: false };
  waiting.splice(waiting.indexOf(pending), 1, cut, ...(cursor.done ? [] : [lazyRecord(cursor, true)]));
  return cut;
}

/** The final check of a record, asked inside the pull: a permit that throws is a no. */
export function permits(pending: PendingRecord): boolean {
  try {
    return pending.permit?.() !== false;
  } catch {
    return false;
  }
}

/**
 * A record's own denial handler, run after the record was dropped unsent. It may stay synchronous (the dropped ciphertext
 * never leaves), but a throw from it must not lose the pull.
 */
export function denied(pending: PendingRecord): void {
  try {
    pending.onDenied?.();
  } catch {
    // The stream's own bookkeeping failed: the record is still dropped.
  }
}
