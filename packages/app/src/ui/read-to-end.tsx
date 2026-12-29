/**
 * A TEXT THAT IS ALLOWED ONLY AFTER ITS END WAS IN SIGHT. A request that lets something through (a long command, a long file, a prompt) is
 * shown whole in a box that scrolls, and says by `onRead` when the person has seen its end: the box is at its own end AND that end is on the
 * screen, inside every part around it that scrolls (the buttons may stand away from the text). Once read it stays read (a later resize or a
 * shorter box never takes it back) unless the CONTENT grows afterwards, but read belongs to ONE text: each text gets a NEW box
 * (keyed by the text), so when the ferret asks again, or the same place shows the next card, the new text begins at its top and is not read
 * until its own end was in sight. A box out of sight (another tab in front,
 * zero height) says nothing until it is shown. No yes may be pressed before `onRead(true)`; a no never waits.
 *
 * The end counts once it has stayed there, with nothing over it, for `staysMs`; a text that is whole in sight comes free by itself after that time.
 */
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Pixels: a scroll position is a broken number on some screens, so "at the end" is the last few. */
const END_NEAR = 4;

/** Pixels, two lines and a little: a text that lacks no more than this in its box gets that room, for nobody sees that so little is hidden. The taller box is 16rem and this. */
const LITTLE = 48;

/** A text that waits is looked at this often in the time its end has to stay: what comes to lie over it, or goes, tells nobody. */
const LOOKS = 5;

/** Whether the element is on the screen now: inside the window and inside every box around it that cuts off what is over its edge, with nothing of another part lying over it. */
const isInSight = (element: Element, text: Element): boolean => {
  if (document.visibilityState === 'hidden') return false;
  const { top, bottom, left, width } = element.getBoundingClientRect();
  /** The part of the screen all those boxes leave. */
  let from = 0;
  let to = window.innerHeight;
  const isWithin = (low: number, high: number): boolean => {
    from = Math.max(from, low);
    to = Math.min(to, high);
    return top >= low - END_NEAR && bottom <= high + END_NEAR;
  };
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (around === document.body || around === document.documentElement) continue;
    if (!CUTS.test(getComputedStyle(around).overflowY)) continue;
    const edge = around.getBoundingClientRect();
    if (!isWithin(edge.top, edge.bottom)) return false;
  }
  if (!isWithin(0, window.innerHeight)) return false;
  // No size: nothing is laid out (a test), so nothing can lie over it.
  if (width === 0) return true;
  // A little over the end, inside the text and never on its edge; where its last few pixels are cut off, at the nearest place that is not.
  const hit = document.elementFromPoint(left + width / 2, Math.max(from + 1, Math.min(to - 2, top - 2)));
  if (hit === null) return false;
  // A part that takes no press yet shows what holds it, and that is no cover; the page itself is what shows where a dialog has switched it off, and that is one.
  return text.contains(hit) || (hit.contains(text) && hit !== document.body && hit !== document.documentElement);
};
const CUTS = /auto|scroll|hidden|clip/u;

export function ReadToEnd(props: {
  readonly text: string;
  /** The box's name for a screen reader. */
  readonly label?: string;
  readonly onRead: (isRead: boolean) => void;
  /** How the text is drawn (Markdown, say), when plain letters are not how it reads; `text` is still what must be read and what keys the box. */
  readonly children?: ReactNode;
  /** The text stands at its whole height, without a frame: the page around it scrolls. */
  readonly page?: boolean;
  /** How long (ms) the end must have stayed in sight, without a break, before it counts. */
  readonly staysMs?: number;
  /** Whether that time runs now: nothing is left to do but wait. */
  readonly onStays?: (stays: boolean) => void;
}) {
  return <ReadBox key={props.text} {...props} />;
}

function ReadBox({
  text,
  label = 'The whole text',
  onRead,
  children,
  page = false,
  staysMs = 0,
  onStays,
}: {
  readonly text: string;
  /** The box's name for a screen reader. */
  readonly label?: string;
  readonly onRead: (isRead: boolean) => void;
  readonly children?: ReactNode;
  readonly page?: boolean;
  readonly staysMs?: number;
  readonly onStays?: (stays: boolean) => void;
}) {
  const box = useRef<HTMLElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const wasRead = useRef(false);
  /** How tall the content was when it was read: content that grows after that (a part that loads, a picture, a block that colours itself) is not read. */
  const readHeight = useRef(0);
  /** Who hears it may be another function at every drawing: that must not begin the time anew. */
  const hears = useRef({ onRead, onStays });
  hears.current = { onRead, onStays };
  /**
   * How many looks in a row found the end in sight; only the clock's looks count, never one an event asked for. Counted, not timed: while the page is too busy to
   * look, nobody knows what stood over the end, so that time is worth one look.
   */
  const looks = useRef(0);
  const [roomier, setRoomier] = useState(false);
  const look = useCallback(
    (isTick = false): void => {
      const element = box.current;
      if (element === null) return;
      const lacks = element.scrollHeight - element.clientHeight;
      // Room only: whether the end is in sight is measured again after it, by the same rule.
      if (!page && element.clientHeight > 0 && lacks > 0 && lacks <= LITTLE) setRoomier(true);
      const grew = wasRead.current && element.scrollHeight > readHeight.current + END_NEAR;
      if (wasRead.current && !grew) return;
      const isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - END_NEAR;
      const isSeen = isAtEnd && element.clientHeight > 0 && end.current !== null && isInSight(end.current, element);
      looks.current = isSeen && !grew ? looks.current + (isTick ? 1 : 0) : 0;
      wasRead.current = isSeen && (staysMs <= 0 || looks.current >= LOOKS);
      readHeight.current = wasRead.current ? element.scrollHeight : 0;
      hears.current.onStays?.(isSeen && !wasRead.current);
      hears.current.onRead(wasRead.current);
    },
    [staysMs, page],
  );
  useLayoutEffect(() => {
    look();
    const element = box.current;
    if (element === null) return undefined;
    // The box keeps its size while its content grows (it is capped and scrolls), so the size alone says nothing: watch the content too.
    const asked = (): void => look();
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(asked);
    sizes?.observe(element);
    const changes = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(asked);
    changes?.observe(element, { childList: true, subtree: true, characterData: true });
    element.addEventListener('load', asked, true);
    // The end comes on the screen when a part around the box scrolls, when the window changes, or by itself (what stood over it went).
    document.addEventListener('scroll', asked, { capture: true, passive: true });
    document.addEventListener('visibilitychange', asked);
    window.addEventListener('resize', asked);
    const comes =
      typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(asked, { threshold: [0, 1] });
    if (end.current !== null) comes?.observe(end.current);
    const every =
      staysMs <= 0
        ? undefined
        : setInterval(() => {
            if (!wasRead.current) look(true);
          }, staysMs / LOOKS);
    return () => {
      clearInterval(every);
      document.removeEventListener('scroll', asked, { capture: true });
      document.removeEventListener('visibilitychange', asked);
      window.removeEventListener('resize', asked);
      comes?.disconnect();
      sizes?.disconnect();
      changes?.disconnect();
      element.removeEventListener('load', asked, true);
    };
  }, [look, staysMs]);
  return (
    <section
      aria-label={label}
      className={
        page
          ? 'm-0 min-w-0 whitespace-pre-wrap break-words'
          : `m-0 ${roomier ? 'max-h-[calc(16rem+48px)]' : 'max-h-64'} min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface-2 p-2 font-mono text-cell leading-base text-fg`
      }
      data-read-to-end=""
      ref={box}
      // A box that scrolls is reached with the keyboard too; a page that scrolls has its own keys.
      tabIndex={page ? undefined : 0}
    >
      {children ?? text}
      <span aria-hidden="true" className="block h-px" data-read-end="" ref={end} />
    </section>
  );
}
