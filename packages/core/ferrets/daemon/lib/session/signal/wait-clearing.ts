/**
 * The mark a declared wait's `session.waiting_cleared` journal line carries when the CLOCK ended it (the monitor's expiry), and not
 * the ferret or a peer. The monitor clears the record FIRST and only then sends the wake to the pane; a wake sent into a pane that is
 * already gone (a restart, a computer that was off) is never typed, so such a clearing leaves the ferret still owed its wake. The
 * silent return reads it: a clearing with this mark does not close the wait it ended.
 */
export const WAIT_CLEARED_BY = 'clock';

/** The `data` a clearing line carries beside its reason: the mark when the clock ended the wait, nothing when anybody else did. */
export function clearingMark(byClock: boolean): { readonly by: typeof WAIT_CLEARED_BY } | Record<string, never> {
  return byClock ? { by: WAIT_CLEARED_BY } : {};
}

/** Whether a `session.waiting_cleared` line's data says the clock ended the wait. */
export function clearedByClock(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { readonly by?: unknown }).by === WAIT_CLEARED_BY;
}
