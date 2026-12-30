/**
 * ANSWERS WAIT UNTIL THE REQUEST WAS IN SIGHT: one rule for every place that draws an answer which allows something (the foot of a page, the window, a
 * chat, a list). One is left out: in the window a kind whose buttons stand in a form of its own keeps them there, under what they send. The FIRST LINE and the END of this very text must each have stood in front of the person for a moment, there. Both, for a chat rolls to its
 * newest card by itself: the end alone is in sight then, and nobody saw where it began. One after the other counts, so a text taller than the screen can be
 * answered; a short one has both in sight at once and asks for nothing more.
 *
 * STOOD: a mark that only passes by, however slowly, while the page rolls or still builds, was not in front of anybody. In a text on a page nothing may lie
 * over it either. Never how MUCH of the card: a long one on a low screen would never be enough.
 *
 * ANOTHER VERSION begins anew; the same one read in again does not. A text that GROWS (a picture, an opened part, bigger letters) has another end; one that
 * grows with what the person types or pastes into it has not.
 */
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageCovered } from './overlay-layers.tsx';
import { MOVED_PX, onTop, STOOD_STILL } from './use-stood-still.ts';

/** How much of the element, or of the screen, must be the element for it to stand in front of the person. */
const IN_FRONT = 0.4;

/**
 * Whether the element is in front of the person now: the page in front, no sheet over it, the element in sight. In doubt: no. `inWindow`: it stands in
 * the window itself, which is what covers the page.
 */
export function useInFront(box: RefObject<HTMLElement | null>, wanted: boolean, inWindow = false): boolean {
  const covered = usePageCovered();
  const [sight, setSight] = useState(false);
  const [awake, setAwake] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const look = (): void => setAwake(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  useEffect(() => {
    const element = box.current;
    if (!wanted || element === null || typeof IntersectionObserver === 'undefined') {
      setSight(false);
      return undefined;
    }
    const watch = new IntersectionObserver(
      seen => {
        const last = seen.at(-1);
        if (last === undefined) return;
        const screen = last.rootBounds?.height ?? window.innerHeight;
        setSight(
          last.isIntersecting &&
            (last.intersectionRatio >= IN_FRONT || last.intersectionRect.height >= screen * IN_FRONT),
        );
      },
      { threshold: [0, 0.1, 0.2, 0.3, IN_FRONT, 0.6, 0.8, 1] },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [box, wanted]);
  return sight && awake && (inWindow || !covered);
}

/** Where the answers stand: at the foot of a page, in the window, or in the text itself (a chat, a list). */
export type SeenPlace = 'foot' | 'window' | 'text';

export interface WholeSeenOptions {
  /** The text, with its answers when they stand in it. */
  readonly box: RefObject<HTMLElement | null>;
  /** The row of answers, where it stands in the text: what comes above it is what must be read. */
  readonly answers: RefObject<HTMLElement | null>;
  /** What is asked, and in which version. */
  readonly version: string;
  readonly wanted: boolean;
  readonly place: SeenPlace;
}

/**
 * Whether nothing lies over the text at this mark: free in two places of three, for a small thing that floats in the middle (the chat's way to its latest
 * message) hides no line. No size: nothing is laid out (a test), so nothing can lie over it.
 */
const isClear = (box: HTMLElement | null, mark: HTMLElement | null): boolean => {
  if (box === null || mark === null) return false;
  const { left, width, top } = mark.getBoundingClientRect();
  return width === 0 || [0.1, 0.5, 0.9].filter(share => onTop(box, left + width * share, top)).length >= 2;
};

/** Whether the person is writing in a field of the text: it grows with their own words. */
const isWrittenIn = (box: HTMLElement): boolean => {
  const field = document.activeElement;
  return field !== null && box.contains(field) && field.matches('input, textarea, [contenteditable]');
};

/** How tall the text is: down to its answers where they stand in it. */
const textHeight = (box: HTMLElement, answers: HTMLElement | null): number => {
  const whole = box.getBoundingClientRect();
  if (answers === null || !box.contains(answers)) return whole.height;
  // The row takes no box of its own (`contents`), so its place is that of what it holds.
  const inside = document.createRange();
  inside.selectNodeContents(answers);
  const row = inside.getBoundingClientRect();
  return row.height === 0 ? whole.height : row.top - whole.top;
};

/** True once the mark stood in front, unmoved, for {@link STOOD_STILL}; for this version, until `forget`. */
function useStood(
  mark: RefObject<HTMLElement | null>,
  inFront: boolean,
  version: string,
  isReady: () => boolean,
): { readonly stood: boolean; readonly held: boolean; readonly forget: () => void } {
  const [stoodFor, setStoodFor] = useState<string | undefined>();
  /** Its time was over and it did not count (covered, a picture still loads): it may take long, so nothing is drawn early for it any more. */
  const [heldFor, setHeldFor] = useState<string | undefined>();
  const [round, setRound] = useState(0);
  const ready = useRef(isReady);
  ready.current = isReady;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` starts the count anew after a `forget`.
  useEffect(() => {
    if (!inFront) return undefined;
    const top = (): number => mark.current?.getBoundingClientRect().top ?? 0;
    let at = top();
    const count = (): void => {
      const now = top();
      const isStill = Math.abs(now - at) <= MOVED_PX;
      at = now;
      const isReadyNow = ready.current();
      if (isStill && isReadyNow) {
        setStoodFor(version);
        return;
      }
      setHeldFor(isReadyNow ? undefined : version);
      timer = setTimeout(count, STOOD_STILL.ms);
    };
    let timer = setTimeout(count, STOOD_STILL.ms);
    return () => {
      clearTimeout(timer);
      setHeldFor(undefined);
    };
  }, [mark, inFront, version, round]);
  const forget = useCallback((): void => {
    setStoodFor(undefined);
    setRound(now => now + 1);
  }, []);
  return { stood: stoodFor === version, held: heldFor === version, forget };
}

/**
 * The two marks (`start`, `end`: the caller draws them around its text), whether the whole was seen, and the way to what was not.
 *
 * `counting`, never at the foot of a page: the text stands in front whole since it came, and its moment is not over. The answers may be DRAWN then, and still
 * count for nothing: so their own rest (`use-stood-still.ts`) runs beside this one and not after it. A page still builds above its foot, and there the yes
 * would stand for a blink and go again; so would it where another version takes the place of the first. Once: answers may need more room than the way to the
 * request, and that can push the end out of sight. Then the way stands there until the end was seen, and nothing swings to and fro.
 */
export function useWholeSeen({ box, answers, version, wanted, place }: WholeSeenOptions) {
  const inWindow = place === 'window';
  const start = useRef<HTMLSpanElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  /** The end a kind names itself (`RequestEnd`), where more stands below it that allows nothing. */
  const [kindEnd, setKindEnd] = useState<HTMLSpanElement | null>(null);
  const last = useMemo(() => (kindEnd === null ? end : { current: kindEnd }), [kindEnd]);
  const startInFront = useInFront(start, wanted, inWindow);
  const endInFront = useInFront(last, wanted, inWindow);
  const [readers, setReaders] = useState(0);
  /** A part of the text began (1) or ended (-1) to read: what it reads in may push the end down, so nothing counts meanwhile. */
  const tell = useCallback((by: 1 | -1): void => setReaders(now => now + by), []);
  const reads = readers > 0;
  // A picture has its height only once it is loaded, and then the end moves down: until then this is not the end.
  const isLoading = useCallback(
    (): boolean => [...(box.current?.querySelectorAll('img') ?? [])].some(each => !each.complete),
    [box],
  );
  const isFree = (mark: RefObject<HTMLElement | null>): boolean =>
    place !== 'text' || isClear(box.current, mark.current);
  const first = useStood(start, startInFront && !reads, version, () => isFree(start));
  const whole = useStood(last, endInFront && !reads, version, () => !isLoading() && isFree(last));
  const seen = first.stood && whole.stood;

  /** How tall the text was when its end was seen. */
  const tall = useRef<number | undefined>(undefined);
  const [grewFor, setGrewFor] = useState<string | undefined>();
  const { forget } = whole;
  useEffect(() => {
    const element = box.current;
    if (!whole.stood || element === null || typeof ResizeObserver === 'undefined') return undefined;
    tall.current = textHeight(element, answers.current);
    const watch = new ResizeObserver(() => {
      const now = textHeight(element, answers.current);
      if (now <= (tall.current ?? 0) + MOVED_PX) return;
      if (isWrittenIn(element)) {
        tall.current = now;
        return;
      }
      setGrewFor(version);
      forget();
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [box, answers, whole.stood, version, forget]);

  const [countingFor, setCountingFor] = useState<string | undefined>();
  const lostFor = useRef<string | undefined>(undefined);
  const cameWith = useRef(version);
  const startCounts = startInFront || first.stood;
  useEffect(() => {
    // What was read in may have pushed the end down, and that is told a moment later: nothing is drawn early for it.
    if (reads) lostFor.current = version;
    if (!endInFront || !startCounts || reads) return undefined;
    const isFresh = place !== 'foot' && cameWith.current === version && lostFor.current !== version;
    if ((isFresh || grewFor === version) && !isLoading()) setCountingFor(version);
    return () => setCountingFor(undefined);
  }, [endInFront, startCounts, reads, version, place, grewFor, isLoading]);
  useEffect(() => {
    if (!endInFront) return undefined;
    return () => {
      lostFor.current = version;
    };
  }, [endInFront, version]);

  const toStart = !first.stood;
  /** To the first line, and from there to the end: always to what was not seen yet, so it never leads round in a circle. */
  const look = useCallback((): void => {
    const to = toStart ? start.current : last.current;
    if (to === null) return;
    // As the reader's own scroll: a chat that follows its end stops doing so, and does not take the reader back to it.
    if (toStart && typeof WheelEvent !== 'undefined')
      to.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
    to.scrollIntoView?.({ block: toStart ? 'start' : 'end', behavior: 'smooth' });
  }, [toStart, last]);
  const counting = !seen && countingFor === version && !(first.held && !first.stood) && !(whole.held && !whole.stood);
  return { start, end, setKindEnd, seen, counting, tell, look };
}
