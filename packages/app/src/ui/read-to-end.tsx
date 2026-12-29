/**
 * A TEXT THAT IS ALLOWED ONLY AFTER ITS END WAS IN SIGHT. A request that lets something through (a long command, a long file, a prompt) is
 * shown whole in a box that scrolls, and says by `onRead` when the person has seen its end: the box is at its own end AND that end is on the
 * screen, inside every part around it that scrolls (the buttons may stand away from the text). Once read it stays read (a later resize or a
 * shorter box never takes it back) unless the CONTENT grows afterwards, but read belongs to ONE text: each text gets a NEW box
 * (keyed by the text), so when the ferret asks again, or the same place shows the next card, the new text begins at its top and is not read
 * until its own end was in sight. A box out of sight (another tab in front,
 * zero height) says nothing until it is shown. No yes may be pressed before `onRead(true)`; a no never waits.
 */
import { type ReactNode, useCallback, useLayoutEffect, useRef } from 'react';

/** Pixels: a scroll position is a broken number on some screens, so "at the end" is the last few. */
const END_NEAR = 4;

/** Whether the element is on the screen now: inside the window and inside every box around it that cuts off what is over its edge. */
const isInSight = (element: Element): boolean => {
  const { top, bottom } = element.getBoundingClientRect();
  const isWithin = (from: number, to: number): boolean => top >= from - END_NEAR && bottom <= to + END_NEAR;
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (around === document.body || around === document.documentElement) continue;
    if (!CUTS.test(getComputedStyle(around).overflowY)) continue;
    const edge = around.getBoundingClientRect();
    if (!isWithin(edge.top, edge.bottom)) return false;
  }
  return isWithin(0, window.innerHeight);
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
  /**
   * How long (ms) the end must have STAYED in sight before it counts. For a page whose parts come one after the other: until the message box and the buttons stand,
   * the end of a long text may be on the screen for a moment, and nobody has read it.
   */
  readonly staysMs?: number;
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
}: {
  readonly text: string;
  /** The box's name for a screen reader. */
  readonly label?: string;
  readonly onRead: (isRead: boolean) => void;
  readonly children?: ReactNode;
  readonly page?: boolean;
  readonly staysMs?: number;
}) {
  const box = useRef<HTMLElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const wasRead = useRef(false);
  /** How tall the content was when it was read: content that grows after that (a part that loads, a picture, a block that colours itself) is not read. */
  const readHeight = useRef(0);
  /** Who hears it may be another function at every drawing: that must not begin the time anew. */
  const tell = useRef(onRead);
  tell.current = onRead;
  /** Runs while the end is in sight and has not stayed there long enough. */
  const stays = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const look = useCallback((): void => {
    const element = box.current;
    if (element === null) return;
    const grew = wasRead.current && element.scrollHeight > readHeight.current + END_NEAR;
    if (wasRead.current && !grew) return;
    const isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - END_NEAR;
    const isSeen = isAtEnd && element.clientHeight > 0 && end.current !== null && isInSight(end.current);
    if (!isSeen || grew) {
      clearTimeout(stays.current);
      stays.current = undefined;
    }
    if (isSeen && staysMs > 0) {
      // Any look that finds it out of sight stops this, so what counts is time without a break.
      stays.current ??= setTimeout(() => {
        wasRead.current = true;
        readHeight.current = element.scrollHeight;
        tell.current(true);
      }, staysMs);
      wasRead.current = false;
      return tell.current(false);
    }
    wasRead.current = isSeen;
    readHeight.current = wasRead.current ? element.scrollHeight : 0;
    tell.current(wasRead.current);
  }, [staysMs]);
  useLayoutEffect(() => {
    look();
    const element = box.current;
    if (element === null) return undefined;
    // The box keeps its size while its content grows (it is capped and scrolls), so the size alone says nothing: watch the content too.
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(look);
    sizes?.observe(element);
    const changes = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(look);
    changes?.observe(element, { childList: true, subtree: true, characterData: true });
    element.addEventListener('load', look, true);
    // The end comes on the screen when a part around the box scrolls, when the window changes, or by itself (what stood over it went).
    document.addEventListener('scroll', look, { capture: true, passive: true });
    window.addEventListener('resize', look);
    const comes =
      typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(look, { threshold: [0, 1] });
    if (end.current !== null) comes?.observe(end.current);
    return () => {
      document.removeEventListener('scroll', look, { capture: true });
      window.removeEventListener('resize', look);
      clearTimeout(stays.current);
      stays.current = undefined;
      comes?.disconnect();
      sizes?.disconnect();
      changes?.disconnect();
      element.removeEventListener('load', look, true);
    };
  }, [look]);
  return (
    <section
      aria-label={label}
      className={
        page
          ? 'm-0 min-w-0 whitespace-pre-wrap break-words'
          : 'm-0 max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface-2 p-2 font-mono text-cell leading-base text-fg'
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
