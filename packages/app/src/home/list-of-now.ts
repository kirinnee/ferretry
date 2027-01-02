import { useEffect, useRef, useState } from 'react';
import type { BackgroundRead } from '../hooks/use-reread.ts';
import { isOfNow, useAnswersSince } from './returned-at.ts';

/**
 * An open page reads its list again when it is this old, as often as the side bar reads its own. It asks no maker: the computer answers from
 * what it holds, so two pages opened at different times say the same number after this long at most.
 */
const LIST_OLD_MS = 2 * 60_000;
/** After a read that failed an open page tries again by itself this much later. */
const TRY_AGAIN_MS = 60_000;
/** How often an open page looks at its clock: the words that say an age go on by themselves. */
const LOOK_MS = 30_000;

/** What a page knows of its own list: when the read that brought it LEFT, and when its last read by itself failed. Neither: the first read is out. */
export interface ListOnPage {
  readonly readAt?: number | undefined;
  readonly failedAt?: number | undefined;
}

/** The last failure nothing has answered since. */
const openFailure = ({ readAt, failedAt }: ListOnPage, missedAt: number | undefined): number | undefined => {
  if (readAt === undefined && failedAt === undefined) return undefined;
  const last = Math.max(failedAt ?? Number.NEGATIVE_INFINITY, missedAt ?? Number.NEGATIVE_INFINITY);
  return last === Number.NEGATIVE_INFINITY || (readAt !== undefined && readAt >= last) ? undefined : last;
};

/**
 * A PAGE LEFT OPEN KEEPS ITS LIST OF NOW. Nothing says "a number was read again" to an open page, so the page looks at the age of its list
 * itself. ONE rule for every page that draws the logins, so two of them left open never show two numbers for one login for long.
 *
 * - `read` is called when the list is two minutes old, when the tab is shown again and when the computer is back; never while the tab is
 *   hidden. It brings the numbers, throws when it could not, and is the page's own: it must not draw over what a person is typing.
 * - A read that failed leaves the list and its time alone. It is tried again a minute later, and at once when something new happened.
 * - The page draws again every half minute, so "read 2 min ago" goes on by itself, also when no read gets through.
 */
export function useListOfNow(
  list: ListOnPage,
  read: (call: BackgroundRead) => Promise<unknown>,
  now: () => number = Date.now,
): void {
  const clock = useRef(now);
  clock.current = now;
  const ask = useRef(read);
  ask.current = read;
  // One function for the life of the page: a caller may hand in a new clock on every render.
  const [at] = useState(() => () => clock.current());
  const [tick, setTick] = useState(at);
  useEffect(() => {
    const every = setInterval(() => setTick(at()), LOOK_MS);
    return () => clearInterval(every);
  }, [at]);

  const since = useAnswersSince(at);
  const [missedAt, setMissedAt] = useState<number | undefined>(undefined);
  const { readAt } = list;
  const first = readAt === undefined && list.failedAt === undefined;
  // Another computer's list is being read for the first time: what failed before was not about it.
  useEffect(() => {
    if (first) setMissedAt(undefined);
  }, [first]);

  const failure = openFailure(list, missedAt);
  const failed = failure !== undefined;
  const old = readAt !== undefined && tick - readAt >= LIST_OLD_MS;
  const again = failure !== undefined && tick - failure >= TRY_AGAIN_MS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: these five say when a read is due; the failure's own time is no new reason
  useEffect(() => {
    if (first || document.visibilityState === 'hidden') return;
    // The minute after a failure holds only while nothing new happened.
    if (failed && !again && isOfNow(failure, since)) return;
    if (readAt !== undefined && isOfNow(readAt, since) && !old) return;
    const ending = new AbortController();
    ask.current({ quiet: true, signal: ending.signal }).catch(() => {
      if (!ending.signal.aborted) setMissedAt(at());
    });
    return () => ending.abort();
  }, [since, readAt, old, failed, again]);
}
