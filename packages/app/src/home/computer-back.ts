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

/**
 * Calls `again(downSince)` once each time this computer's feed turns live after being down; `downSince` is when it went down (or
 * when this place was first drawn, if it was drawn while the computer was down). Outside a per-daemon view it never fires.
 */
export function useComputerBack(again: (downSince: number) => void, now: () => number = Date.now): void {
  const online = useViewPlace()?.online ?? true;
  const latest = useRef(again);
  latest.current = again;
  const clock = useRef(now);
  clock.current = now;
  const downSince = useRef<number | undefined>(online ? undefined : now());
  useEffect(() => {
    if (!online) {
      downSince.current ??= clock.current();
      return;
    }
    const since = downSince.current;
    downSince.current = undefined;
    if (since !== undefined) latest.current(since);
  }, [online]);
}

/**
 * Whether a place must read after the computer came back: it never read well (`undefined`: nothing answered yet, or the last read
 * failed), or what it holds is older than the gap, so a change may have been missed while the feed was down.
 */
export const staleAfterGap = (lastReadAt: number | undefined, downSince: number): boolean =>
  lastReadAt === undefined || lastReadAt < downSince;
