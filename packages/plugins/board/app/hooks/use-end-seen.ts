/**
 * Says once that the end of a text was on the screen, with the app in front, for a moment: a text is drawn a little after its place is, so its
 * end passes by the top of the screen first, and a page that is only leafed through was not read. A diagram that is still being made pushes the end down
 * when it comes, so the end counts only when nothing around it is on its way. A browser that cannot tell says nothing.
 */
import { END_STAYS_MS, holdsDrawing, lastLineInSight, whenEndStands } from '@ferretry/app';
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
    let drop = (): void => undefined;
    let inside = false;
    let watch: IntersectionObserver | undefined;
    /**
     * How much of the window's foot is covered at the place of the end; 0 when the end stands free. The strip under a foot that stays in sight is no place to
     * read either; buttons that do not stay (a design's in a wide view, beside the version) stand over the text and cover nothing.
     */
    const covered = (): number => {
      const bar = over?.current ?? null;
      if (bar === null) return 0;
      const lid = bar.getBoundingClientRect();
      const spot = mark.getBoundingClientRect();
      const stays = (): boolean => getComputedStyle(bar.closest('.fy-work-doc__actions') ?? bar).position === 'sticky';
      return spot.bottom <= lid.top + 1 || (spot.top >= lid.bottom && !stays()) ? 0 : window.innerHeight - lid.top;
    };
    const seen = (): void => {
      const foot = covered();
      if (foot > 0) {
        // Asked again for the part of the window above the foot: it answers when the reader has scrolled that far.
        begin(foot);
        return;
      }
      // It was pushed out in this very moment: the observer says so next.
      if (mark.getBoundingClientRect().top >= window.innerHeight) return;
      // The mark is in sight, and the last line right before it may lie behind what stands at the top of the page: asked again after the same time.
      if (!lastLineInSight(mark.previousElementSibling ?? mark)) {
        look();
        return;
      }
      stop();
      tell.current?.();
    };
    const look = (): void => {
      drop();
      if (!inside || document.visibilityState !== 'visible') return;
      const text = mark.closest('.fy-work-doc');
      if (text !== null && holdsDrawing(text)) {
        drop = whenEndStands(text, mark, seen);
        return;
      }
      const timer = setTimeout(seen, END_SEEN_MS);
      drop = () => clearTimeout(timer);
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
      drop();
      watch?.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
    document.addEventListener('visibilitychange', look);
    begin(0);
    return stop;
  }, [end, of, asked, over]);
};
