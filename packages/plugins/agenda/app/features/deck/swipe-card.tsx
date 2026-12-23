/**
 * THE CARD'S FINGER: wraps one card, reads a TOUCH drag with the rules of `swipe-gesture.ts`, MOVES the card with the finger and
 * shows what letting go would do on the ground the card uncovers (never over the card's head). There is no fly-off: the next card simply comes. It decides nothing about answers:
 * `says` names the directions that mean something, `capture` takes what the card showed when the finger locked, and `onCommit`
 * hands that back at release (a card rewritten meanwhile must not answer for what it shows now). A drag never starts on a control;
 * the page's own scrolling is never taken; a drag holds to the axis it locked on and is cancelled if the finger leaves it.
 */

import { type CSSProperties, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { type Direction, intentOf, isTouch, lockOf, startsOnInteractive } from './swipe-gesture.ts';

export interface SwipeCardProps<Held> {
  readonly children: ReactNode;
  /** The words each direction says on the ground while the finger is down; a direction with none gives nothing. */
  readonly says: Readonly<Partial<Record<Direction, string>>>;
  /** What the card shows right now: called when the finger locks, and handed back to `onCommit` at release. */
  readonly capture: () => Held;
  /** Tells the deck the owner let go past the threshold. `false`: nothing was done (the card springs back). */
  readonly onCommit: (direction: Direction, held: Held) => boolean;
  readonly reduced: boolean;
}

interface Drag<Held> {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  /** The touch began in the card's head, which does not scroll: there up and down are answers, not scrolling. */
  readonly fromHead: boolean;
  lock: 'sideways' | 'vertical' | null;
  held: Held | null;
  dx: number;
  dy: number;
}

const AXIS: Readonly<Record<'sideways' | 'vertical', readonly Direction[]>> = {
  sideways: ['left', 'right'],
  vertical: ['up', 'down'],
};

export function SwipeCard<Held>({ children, says, capture, onCommit, reduced }: SwipeCardProps<Held>) {
  const drag = useRef<Drag<Held> | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [pull, setPull] = useState<{ dx: number; dy: number; direction: Direction | null; progress: number } | null>(
    null,
  );
  const gives = new Set(Object.keys(says) as Direction[]);

  const end = (event: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const current = drag.current;
    if (current === null || current.id !== event.pointerId) return;
    drag.current = null;
    setPull(null);
    if (cancelled || current.lock === null || current.held === null) return;
    const intent = intentOf(current.dx, current.dy, box.current?.clientWidth ?? 0, gives);
    // The finger left the axis it locked on: nothing was meant.
    if (!intent.committed || intent.direction === null || !AXIS[current.lock].includes(intent.direction)) return;
    onCommit(intent.direction, current.held);
  };

  // The card moves along the axis it locked on, with a little tilt sideways.
  const moved = pull === null || reduced ? undefined : pull;
  const style =
    moved === undefined
      ? undefined
      : ({
          '--deck-dx': `${moved.dx}px`,
          '--deck-dy': `${moved.dy}px`,
          '--deck-tilt': `${moved.dx / 40}deg`,
        } as CSSProperties);
  const stamp = pull?.direction != null ? says[pull.direction] : undefined;

  return (
    <div
      className="fy-deck__stage"
      data-deck-stage=""
      data-reduced={reduced ? '' : undefined}
      onPointerCancel={event => end(event, true)}
      onPointerDown={event => {
        if (!isTouch(event) || drag.current !== null || startsOnInteractive(event.target)) return;
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          fromHead: event.target instanceof Element && event.target.closest('.fy-ask-head') !== null,
          lock: null,
          held: null,
          dx: 0,
          dy: 0,
        };
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (current === null || current.id !== event.pointerId) return;
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (current.lock === null) {
          const lock = lockOf(dx, dy);
          // Up or down from the body is the reader scrolling: handed to the browser. Only the head keeps them.
          if (lock === 'vertical' && !current.fromHead) {
            drag.current = null;
            return;
          }
          if (lock === null) return;
          current.lock = lock;
          // What the card shows NOW is what this swipe answers for, whatever it shows when the finger lets go.
          current.held = capture();
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        // Held to its axis: the other one does not move the card.
        current.dx = dx;
        current.dy = dy;
        const sideways = current.lock === 'sideways';
        const intent = intentOf(dx, dy, box.current?.clientWidth ?? 0, gives);
        setPull({
          dx: sideways ? dx : 0,
          dy: sideways ? 0 : dy,
          direction: intent.direction,
          progress: intent.progress,
        });
      }}
      onPointerUp={event => end(event, false)}
      ref={box}
      style={style}
    >
      {stamp === undefined ? null : (
        <p
          className="fy-deck__ground"
          data-committed={pull !== null && pull.progress >= 1 ? '' : undefined}
          data-direction={pull?.direction ?? undefined}
          role="status"
        >
          {stamp}
        </p>
      )}
      <div className="fy-deck__card" data-deck-card="">
        {children}
      </div>
    </div>
  );
}
