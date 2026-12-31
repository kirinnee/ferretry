/**
 * "AS OF 3:42 PM PST" — said only while a screen shows a body this device HELD, that body is older than
 * {@link STALE_AFTER_MS}, and the daemon has not yet answered the read that confirms or replaces it. Never a spinner:
 * the screen is already readable, and a held body that is a few seconds old is simply current. It never claims more than
 * the device holds: the time is when the store last SAW the daemon say this (a 304 moves it), in the viewer's own zone.
 *
 * A plain function of what the caller knows (`savedAt` from `peekHeld`, its own `now`, whether a live answer has landed),
 * so it needs no timer or hook of its own: the screen re-renders when its read answers, which is when the mark goes.
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { viewerClock, type ViewerClock } from '../shared/viewer-time.ts';

/** A held body younger than this is not marked: it was current a moment ago, and a mark would only flicker. */
export const STALE_AFTER_MS = 10_000;

/**
 * A computer is connected until it has been silent for a while: the mark waits this long, mounted and with no live answer, before it says
 * anything. A held body that a computer replaces in a second or two (the ordinary case on a good road) is drawn with no word over it and
 * nothing moves when the answer lands. `ms` is a holder so a test that wants the mark at once can say so; the app never changes it.
 */
export const staleMarkGrace = { ms: 8_000 };
/** A grace timer that runs this much later than it was set for says the page was asleep, not that the computer was silent. */
const SLEEP_SLACK_MS = 2_000;

export interface StaleMarkProps {
  /** When the store last saw the daemon say this body (epoch ms), from `peekHeld`. */
  readonly savedAt: number;
  /** The caller's clock reading (epoch ms). */
  readonly now: number;
  /** A live answer has landed for the read: the body is no longer the held one. */
  readonly refreshed: boolean;
  /** Pins the zone and locale in a test; production passes nothing. */
  readonly clock?: ViewerClock;
  /** What is missing while the mark stands, as a sentence after the time. */
  readonly missing?: string;
  /** Placement from the host: the mark has no position of its own. */
  readonly className?: string;
  /** Hangs in the shell's strip over the page (no height, so what stands under it never moves). Only a chat's mark asks; every other stays where its page put it. */
  readonly hangs?: boolean;
}

/** The words, or `null` when nothing should be said. Exported for the callers that put them somewhere of their own. */
export function staleMarkText(
  { savedAt, now, refreshed }: Pick<StaleMarkProps, 'savedAt' | 'now' | 'refreshed'>,
  clock: ViewerClock = {},
): string | null {
  if (refreshed || now - savedAt <= STALE_AFTER_MS) return null;
  return `As of ${viewerClock(savedAt, clock)}`;
}

export function StaleMark({ className, clock, hangs = false, missing, ...when }: StaleMarkProps) {
  const text = staleMarkText(when, clock);
  const waiting = text !== null;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setLate(false);
      return undefined;
    }
    if (staleMarkGrace.ms <= 0) return undefined;
    // THE GRACE COUNTS ONLY TIME THE PAGE WAS IN SIGHT: a phone put away has not been listening, so when the page is seen again the mark goes
    // (it is assumed held and current) and the grace begins anew. A timer that ran out while hidden, or far later than it was set, says nothing.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const begin = (): void => {
      clearTimeout(timer);
      setLate(false);
      if (globalThis.document?.visibilityState === 'hidden') return;
      const armedAt = Date.now();
      timer = setTimeout(() => {
        if (globalThis.document?.visibilityState === 'hidden') return;
        if (Date.now() - armedAt > staleMarkGrace.ms + SLEEP_SLACK_MS) begin();
        else setLate(true);
      }, staleMarkGrace.ms);
    };
    const back = (): void => {
      if (globalThis.document?.visibilityState !== 'hidden') begin();
    };
    begin();
    globalThis.document?.addEventListener('visibilitychange', back);
    return () => {
      clearTimeout(timer);
      globalThis.document?.removeEventListener('visibilitychange', back);
    };
  }, [waiting]);
  // No grace (a test that wants the mark at once): drawn in the first frame, no timer.
  if (text === null || !(late || staleMarkGrace.ms <= 0)) return null;
  const mark = (
    <p
      aria-live="polite"
      className={`m-0 w-fit text-meta text-muted${className === undefined ? '' : ` ${className}`}`}
      data-stale-mark=""
      role="status"
    >
      {missing === undefined ? text : `${text}. ${missing}`}
    </p>
  );
  // It hangs where the connection lines hang (no height, so what stands under it never moves); with no frame around it (a test, a bare page) it
  // stands where the caller put it.
  const hanging = hangs ? globalThis.document?.querySelector('[data-slot="status-float"]') : undefined;
  return hanging === null || hanging === undefined ? mark : createPortal(mark, hanging);
}
