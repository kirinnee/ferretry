/**
 * THE COMPUTER COMES BACK, AND THE PAGE READS AGAIN. A place on a computer's first page that read while the link was down
 * ("Could not check …") must not wait for the tab to be hidden and shown: the moment the computer's event feed is live again,
 * whatever failed (or was read before the gap) is read once more.
 *
 * ONE signal for every plugin: the machine's `online` flag of the view place, the one `usePolledList` already reads. No timer
 * and no second read on a normal opening: nothing happens while the computer stays up. "Try again" (`runtime.retryReads`) dials
 * the feed, so it ends here too; an unlock remounts the places, which read as they open.
 */
import { useEffect, useRef } from 'react';
import { useViewPlace } from '../shell/view-place.tsx';

/** How long the feed may take to come live for the first time and the reads of the opening still count: what changes in it is missed. */
const OPENING_MS = 2_000;

/**
 * Calls `again(before)` once each time this computer's feed turns live after being down: what was read before `before` may have
 * missed a change. After a drop that is the moment it is BACK, because a read that got through during the gap still heard nothing
 * of what came after it. For a place drawn while the computer was still connecting it is when the place was drawn, so a normal
 * opening costs no second read; but a feed that took longer than a moment (`OPENING_MS`) to come live left the same gap, and counts as
 * back only now. Outside a per-daemon view it never fires.
 */
export function useComputerBack(again: (before: number) => void, now: () => number = Date.now): void {
  const online = useViewPlace()?.online ?? true;
  const latest = useRef(again);
  latest.current = again;
  const clock = useRef(now);
  clock.current = now;
  const drawnDown = useRef<number | undefined>(online ? undefined : now());
  const dropped = useRef(false);
  const wasOnline = useRef(online);
  useEffect(() => {
    if (!online) {
      dropped.current = wasOnline.current;
      return;
    }
    wasOnline.current = true;
    const at = clock.current();
    const drawn = drawnDown.current;
    const before = dropped.current || (drawn !== undefined && at - drawn > OPENING_MS) ? at : drawn;
    dropped.current = false;
    drawnDown.current = undefined;
    if (before !== undefined) latest.current(before);
  }, [online]);
}

/** An answer up to this old is still "now": a tab looked away from for a moment is not asked about again before it may say "nothing". */
export const ANSWERED_NOW_MS = 10_000;

/** Whether what was read at `lastReadAt` may still be called known NOW when a place is shown again; an older answer waits for its fresh read. */
export const answeredNow = (lastReadAt: number | undefined, now: number): boolean =>
  lastReadAt !== undefined && now - lastReadAt <= ANSWERED_NOW_MS;

/**
 * Whether a place must read after the computer came back: it never read well (`undefined`: nothing answered yet, or the last read
 * failed), or what it holds was read before `before`, so a change may have been missed while the feed was down.
 */
export const staleAfterGap = (lastReadAt: number | undefined, before: number): boolean =>
  lastReadAt === undefined || lastReadAt <= before;
