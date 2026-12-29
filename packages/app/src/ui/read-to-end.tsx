/**
 * A TEXT THAT IS ALLOWED ONLY AFTER ITS END WAS IN SIGHT. A request that lets something through (a long command, a long file, a prompt) is
 * shown whole in a box that scrolls, and says by `onRead` when the person has seen its end: the box is at its own end AND that end is on the
 * screen, inside every part around it that scrolls (the buttons may stand away from the text). Once read it stays read (a later resize or a
 * shorter box never takes it back) unless the CONTENT grows afterwards, but read belongs to ONE text: each text gets a NEW box
 * (keyed by the text), so when the ferret asks again, or the same place shows the next card, the new text begins at its top and is not read
 * until its own end was in sight. A box out of sight (another tab in front,
 * zero height) says nothing until it is shown. No yes may be pressed before `onRead(true)`; a no never waits.
 *
 * The end is the LAST LINE itself, whole, and not only the place after it (`last-line.ts`). Nobody had to scroll through a text that fits on the
 * screen, so its first line has to have been in sight too: else a card that stands half above the edge would come free with one line of it seen.
 * While a dialog has switched the page off, whatever lies over the end is not found there, only the page itself: that counts as covered too.
 *
 * The end counts once it has stayed there, with nothing over it, for `staysMs`; a text that is whole in sight comes free by itself after that time.
 */
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { BEGAN_MARK, EDGE_NEAR, endInSight, firstLineInSight } from './last-line.ts';

/** Pixels, two lines and a little: a text that lacks no more than this in its box gets that room, for nobody sees that so little is hidden. The taller box is 16rem and this. */
const LITTLE = 48;

/** A text that waits is looked at this often in the time its end has to stay: what comes to lie over it, or goes, tells nobody. */
const LOOKS = 5;
/** The first line counts as seen after this many of those looks in a row: one alone may meet a page that is just being put in place, before any eye had it. */
const FIRST_LOOKS = 3;
/** A page that nobody touched is looked at this many times more after its end was read: what still comes may push the text away (five seconds of half a second each). */
const LOOKS_AFTER = 10 * LOOKS;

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
  /** How tall the content was when its first line was in sight (0: it was not yet); content that grew since has to begin anew. */
  const began = useRef(0);
  /** How many of the clock's looks in a row found the first line in sight, as long as it does not count yet. */
  const firstLooks = useRef(0);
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
  /**
   * Somebody scrolled the text, pressed or typed since it was read. Until then a page is still putting itself in place: a text read in passing, that then slides out
   * of sight, is not read.
   */
  const isTouched = useRef(false);
  /** Where the end stood at the clock's look before (at first: when it was drawn): while it still moves, the time has not begun. */
  const stood = useRef(Number.NaN);
  const [roomier, setRoomier] = useState(false);
  const look = useCallback(
    (isTick = false): void => {
      const element = box.current;
      if (element === null) return;
      const lacks = element.scrollHeight - element.clientHeight;
      // Room only: whether the end is in sight is measured again after it, by the same rule.
      if (!page && element.clientHeight > 0 && lacks > 0 && lacks <= LITTLE) setRoomier(true);
      const grew = wasRead.current && element.scrollHeight > readHeight.current + EDGE_NEAR;
      const isSettled = staysMs <= 0 || isTouched.current || looks.current >= LOOKS + LOOKS_AFTER;
      if (wasRead.current && !grew && isSettled) return;
      const before = wasRead.current;
      if (element.scrollHeight > began.current + EDGE_NEAR) began.current = 0;
      // Only the clock's looks, as below: a request that is just being put in its place passes by the whole screen.
      const isFirstIn = began.current === 0 && firstLineInSight(element);
      firstLooks.current = isFirstIn ? firstLooks.current + (isTick ? 1 : 0) : 0;
      if (isFirstIn && (staysMs <= 0 || firstLooks.current >= FIRST_LOOKS)) began.current = element.scrollHeight;
      const isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - EDGE_NEAR;
      const isSeen =
        isAtEnd &&
        element.clientHeight > 0 &&
        end.current !== null &&
        // Both ends in sight are counted side by side: a text that stands whole on the screen waits no longer for having a first line.
        endInSight(end.current, element, began.current > 0 || isFirstIn);
      const at = end.current?.getBoundingClientRect().top ?? Number.NaN;
      const isStill = !isTick || Math.abs(at - stood.current) <= 1;
      if (isTick || Number.isNaN(stood.current)) stood.current = at;
      looks.current = isSeen && !grew && (isStill || before) ? looks.current + (isTick ? 1 : 0) : 0;
      wasRead.current = isSeen && (staysMs <= 0 || looks.current >= LOOKS);
      // The page pushed a text away that nobody had touched: both its ends have to be seen anew.
      if (before && !isSeen) began.current = 0;
      if (!wasRead.current) isTouched.current = false;
      element.toggleAttribute(BEGAN_MARK, began.current > 0);
      readHeight.current = wasRead.current ? element.scrollHeight : 0;
      if (before && wasRead.current) return;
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
    const touched = (): void => {
      if (wasRead.current) isTouched.current = true;
    };
    /** A press or a key looks first: a slow page may not have looked since the text slid away, and that press is not one on a text in sight. */
    const pressed = (): void => {
      look();
      touched();
    };
    const scrolled = ({ target }: Event): void => {
      // Another part of the page (a talk beside it) scrolls by itself.
      if (target instanceof Node && target.contains(element)) touched();
      look();
    };
    document.addEventListener('scroll', scrolled, { capture: true, passive: true });
    document.addEventListener('pointerdown', pressed, { capture: true, passive: true });
    document.addEventListener('keydown', pressed, { capture: true, passive: true });
    // A screen reader and a voice press without either.
    document.addEventListener('click', pressed, { capture: true, passive: true });
    document.addEventListener('visibilitychange', asked);
    window.addEventListener('resize', asked);
    const comes =
      typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(asked, { threshold: [0, 1] });
    if (end.current !== null) comes?.observe(end.current);
    const every =
      staysMs <= 0
        ? undefined
        : setInterval(() => {
            look(true);
          }, staysMs / LOOKS);
    return () => {
      clearInterval(every);
      document.removeEventListener('scroll', scrolled, { capture: true });
      document.removeEventListener('pointerdown', pressed, { capture: true });
      document.removeEventListener('keydown', pressed, { capture: true });
      document.removeEventListener('click', pressed, { capture: true });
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
