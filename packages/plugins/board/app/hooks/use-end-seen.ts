/**
 * Says once that the end of a text was on the screen, with the app in front, for a moment: a text is drawn a little after its place is, so its
 * end passes by the top of the screen first, and a page that is only leafed through was not read. A diagram that is still being made pushes the end down
 * when it comes, so the end counts only when nothing around it is on its way. A browser that cannot tell says nothing.
 */
import { END_STAYS_MS, holdsDrawing, isStillComing } from '@ferretry/app';
import { type RefObject, useEffect, useRef } from 'react';

/** How long the end stands in sight before the text counts as read. */
export const END_SEEN_MS = END_STAYS_MS;

/** Whether this browser can say what is in sight at all: where it cannot, nothing may wait for the end of a text. */
export const canTellSight = (): boolean => typeof IntersectionObserver !== 'undefined';

export const useEndSeen = (
  /** Stands right after the text. */
  end: RefObject<HTMLElement | null>,
  /** Which text it is: another one is looked at anew. Undefined while there is none to read. */
  of: string | undefined,
  onSeen: (() => void) | undefined,
  /** What may lie over the foot of the screen: an end behind it is not in sight. */
  over?: RefObject<HTMLElement | null>,
): void => {
  const tell = useRef(onSeen);
  tell.current = onSeen;
  const asked = onSeen !== undefined;
  useEffect(() => {
    const mark = end.current;
    if (!asked || of === undefined || mark === null || !canTellSight()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inside = false;
    /** Something was on its way at the last look: what it pushes shows only after it, so the end has to stay for a whole new moment. */
    let late = false;
    let watch: IntersectionObserver | undefined;
    /** How much of the window's foot is covered at the place of the end; 0 when the end stands free. The strip under the foot is no place to read either. */
    const covered = (): number => {
      const lid = over?.current?.getBoundingClientRect();
      const spot = mark.getBoundingClientRect();
      return lid === undefined || spot.bottom <= lid.top + 1 ? 0 : window.innerHeight - lid.top;
    };
    const look = (): void => {
      clearTimeout(timer);
      if (!inside || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => {
        const foot = covered();
        if (foot > 0) {
          // Asked again for the part of the window above the foot: it answers when the reader has scrolled that far.
          begin(foot);
          return;
        }
        const text = mark.closest('.fy-work-doc');
        if (holdsDrawing(text)) {
          const wasLate = late;
          late = isStillComing(text);
          if (late || wasLate) {
            look();
            return;
          }
          // It was pushed out in this very moment: the observer says so next.
          if (mark.getBoundingClientRect().top >= window.innerHeight) return;
        }
        stop();
        tell.current?.();
      }, END_SEEN_MS);
    };
    const begin = (foot: number): void => {
      watch?.disconnect();
      inside = false;
      watch = new IntersectionObserver(
        entries => {
          inside = entries.at(-1)?.isIntersecting === true;
          look();
        },
        { rootMargin: `0px 0px -${Math.ceil(foot)}px 0px` },
      );
      watch.observe(mark);
    };
    const stop = (): void => {
      clearTimeout(timer);
      watch?.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
    document.addEventListener('visibilitychange', look);
    begin(0);
    return stop;
  }, [end, of, asked, over]);
};
