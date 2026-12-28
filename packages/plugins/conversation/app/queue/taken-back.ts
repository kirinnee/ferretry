/**
 * The messages THIS device just took back out of a ferret's queue, held for a short while.
 *
 * A read of the queue that was already on its way when the person pressed Cancel can still say "queued" for one poll. A
 * message the ferret refused to type while busy leaves a tombstone in the ledger that the queue's word revives
 * (`joinQueue`), so without this a message just taken back could come back for that one poll. Nothing here is
 * persisted: it is this page's memory, and it is let go after {@link TAKEN_BACK_MS} because by then every read says "cancelled".
 */
const TAKEN_BACK_MS = 2 * 60_000;

const takenBack = new Map<string, number>();

/** Remembers that the person took this message back just now. */
export const markTakenBack = (sendId: string, nowMs: number = Date.now()): void => {
  takenBack.set(sendId, nowMs);
};

/** The ids taken back within the last {@link TAKEN_BACK_MS}; older ones are forgotten as they are read. */
export const takenBackIds = (nowMs: number = Date.now()): ReadonlySet<string> => {
  for (const [sendId, at] of takenBack) if (nowMs - at > TAKEN_BACK_MS) takenBack.delete(sendId);
  return new Set(takenBack.keys());
};
