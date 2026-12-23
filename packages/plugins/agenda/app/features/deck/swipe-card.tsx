/**
 * THE CARD'S FINGER: wraps one card, reads a TOUCH drag with the rules of `swipe-gesture.ts`, stamps what letting go would do while
 * the finger is down, and flies the card off when it commits. It decides nothing about answers: `gives` says which directions mean
 * something, `onCommit` says what happened. A drag never starts on a control; the page's own scrolling is never taken.
 */

import { type CSSProperties, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { type Direction, intentOf, isTouch, lockOf, startsOnInteractive } from './swipe-gesture.ts';

export interface SwipeCardProps {
  readonly children: ReactNode;
  /** The words each direction says while the finger is down ("No", "Skip for now"); a direction with none gives nothing. */
  readonly says: Readonly<Partial<Record<Direction, string>>>;
  /** Tells the deck the owner let go past the threshold. `false`: nothing was done (the card springs back). */
  readonly onCommit: (direction: Direction) => boolean;
  readonly reduced: boolean;
}

interface Drag {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly scrollTop: number;
  lock: 'sideways' | 'vertical' | null;
  dx: number;
  dy: number;
}

export function SwipeCard({ children, says, onCommit, reduced }: SwipeCardProps) {
  const drag = useRef<Drag | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [pull, setPull] = useState<{ dx: number; dy: number; direction: Direction | null; progress: number } | null>(
    null,
  );
  const [gone, setGone] = useState<Direction | null>(null);
  const gives = new Set(Object.keys(says) as Direction[]);

  const end = (event: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const held = drag.current;
    if (held === null || held.id !== event.pointerId) return;
    drag.current = null;
    const width = box.current?.clientWidth ?? 0;
    const intent = intentOf(held.dx, held.dy, width, gives);
    setPull(null);
    if (cancelled || held.lock === null || !intent.committed || intent.direction === null) return;
    if (!onCommit(intent.direction)) return;
    if (reduced) return;
    setGone(intent.direction);
  };

  return (
    <div
      className="fy-deck__card"
      data-deck-card=""
      data-gone={gone ?? undefined}
      onPointerCancel={event => end(event, true)}
      onPointerDown={event => {
        if (!isTouch(event) || drag.current !== null || startsOnInteractive(event.target)) return;
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          scrollTop: 0,
          lock: null,
          dx: 0,
          dy: 0,
        };
      }}
      onPointerMove={event => {
        const held = drag.current;
        if (held === null || held.id !== event.pointerId) return;
        held.dx = event.clientX - held.x;
        held.dy = event.clientY - held.y;
        if (held.lock === null) {
          const lock = lockOf(held.dx, held.dy);
          // Up or down is the reader scrolling, handed to the browser — except a pull DOWN from the top of the body (Skip for now).
          const target = event.target instanceof Element ? event.target : null;
          const atTop = target === null || scrolledToTop(target, event.currentTarget);
          if (lock === 'vertical' && !(held.dy > 0 && atTop)) {
            drag.current = null;
            return;
          }
          held.lock = lock;
          if (lock !== null) event.currentTarget.setPointerCapture(event.pointerId);
        }
        if (held.lock === null) return;
        const intent = intentOf(held.dx, held.dy, box.current?.clientWidth ?? 0, gives);
        setPull({ dx: held.dx, dy: held.dy, direction: intent.direction, progress: intent.progress });
      }}
      onPointerUp={event => end(event, false)}
      ref={box}
      style={
        pull === null || reduced
          ? undefined
          : ({ '--deck-dx': `${pull.dx}px`, '--deck-dy': `${Math.max(0, pull.dy)}px` } as CSSProperties)
      }
    >
      {children}
      {pull?.direction != null && says[pull.direction] !== undefined ? (
        <p
          className="fy-deck__stamp"
          data-committed={pull.progress >= 1 ? '' : undefined}
          data-direction={pull.direction}
          role="status"
        >
          {says[pull.direction]}
        </p>
      ) : null}
    </div>
  );
}

/** Whether every scroller between `target` and `boundary` is at its top (or does not scroll): nothing above to scroll to. */
const scrolledToTop = (target: Element, boundary: Element): boolean => {
  for (let node: Element | null = target; node !== null && node !== boundary; node = node.parentElement)
    if (node.scrollHeight > node.clientHeight + 1 && node.scrollTop > 0) return false;
  return true;
};
