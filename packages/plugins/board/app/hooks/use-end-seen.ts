/**
 * Says once that the end of a text was on the screen, with the app in front, for a moment: a text is drawn a little after its place is, so its
 * end passes by the top of the screen first, and a page that is only leafed through was not read. A browser that cannot tell says nothing.
 */
import { type RefObject, useEffect, useRef } from 'react';

/** How long the end stands in sight before the text counts as read. */
export const END_SEEN_MS = 1000;

export const useEndSeen = (
  /** Stands right after the text. */
  end: RefObject<HTMLElement | null>,
  /** Which text it is: another one is looked at anew. Undefined while there is none to read. */
  of: string | undefined,
  onSeen: (() => void) | undefined,
): void => {
  const tell = useRef(onSeen);
  tell.current = onSeen;
  const asked = onSeen !== undefined;
  useEffect(() => {
    const mark = end.current;
    if (!asked || of === undefined || mark === null || typeof IntersectionObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inside = false;
    const look = (): void => {
      clearTimeout(timer);
      if (!inside || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => {
        stop();
        tell.current?.();
      }, END_SEEN_MS);
    };
    const watch = new IntersectionObserver(entries => {
      inside = entries.at(-1)?.isIntersecting === true;
      look();
    });
    const stop = (): void => {
      clearTimeout(timer);
      watch.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
    document.addEventListener('visibilitychange', look);
    watch.observe(mark);
    return stop;
  }, [end, of, asked]);
};
