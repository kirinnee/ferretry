/**
 * THE CARD'S FINGER: wraps one card, reads a TOUCH drag with the rules of `swipe-gesture.ts`, MOVES the card with the finger and shows
 * what letting go does in a small pill, an icon and ONE word, in the middle of the side the card leaves free. It grows with the finger and
 * fills once letting go counts. A swipe never answers: left is Skip, right is Later; where a side does nothing there is no pill. `capture` takes what the card showed when the finger locked and `onCommit` hands it back at release (a
 * card rewritten meanwhile must not be put off for what it shows now). A drag never starts on a control; the page's own scrolling is
 * never taken; a drag holds to the sideways axis and is cancelled if the finger leaves it.
 */

import { type CSSProperties, type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Clock, SkipForward } from 'lucide-react';
import type { DeckSide } from './deck-words.ts';
import { type Direction, isTouch, lockOf, progressOf, ownsKeys, startsOnInteractive } from './swipe-gesture.ts';

/** Whether the owner is typing: a field has the keyboard, so no swipe starts. */
const typing = (): boolean => ownsKeys(document.activeElement);

/** A touch this close to the left or right edge is the phone's own back gesture. */
const EDGE_PX = 22;

export interface SwipeCardProps<Held> {
  readonly children: ReactNode;
  /** What letting go does in each direction: the pill's icon and word. */
  readonly says: (direction: Direction) => DeckSide;
  /** Whether letting go to the right does something: when it does not the card springs back. */
  readonly canRight: boolean;
  /** What the card shows right now: called when the finger locks, and handed back to `onCommit` at release. */
  readonly capture: () => Held | null;
  /** One act at a time: while the deck is busy no finger starts a swipe (a swipe already begun springs back). */
  readonly disabled: boolean;
  /** Tells the deck the owner let go past the threshold. */
  readonly onCommit: (direction: Direction, held: Held) => void;
  /** Tells the deck a right swipe went where nothing is offered. */
  readonly onRefuse: (direction: Direction) => void;
  readonly reduced: boolean;
}

interface Drag<Held> {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  locked: boolean;
  held: Held | null;
  dx: number;
  dy: number;
}

export function SwipeCard<Held>({
  children,
  says,
  canRight,
  capture,
  disabled,
  onCommit,
  onRefuse,
  reduced,
}: SwipeCardProps<Held>) {
  const drag = useRef<Drag<Held> | null>(null);
  /** An IME is composing words: no swipe starts. */
  const composing = useRef(false);
  useEffect(() => {
    const on = (): void => {
      composing.current = true;
    };
    const off = (): void => {
      composing.current = false;
    };
    document.addEventListener('compositionstart', on);
    document.addEventListener('compositionend', off);
    return () => {
      document.removeEventListener('compositionstart', on);
      document.removeEventListener('compositionend', off);
    };
  }, []);
  const box = useRef<HTMLDivElement | null>(null);
  const [pull, setPull] = useState<{ dx: number; progress: number } | null>(null);

  const end = (event: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const current = drag.current;
    if (current === null || current.id !== event.pointerId) return;
    drag.current = null;
    setPull(null);
    if (cancelled || disabled || !current.locked || current.held === null) return;
    // Past the distance AND still within the slope at release, else it springs back.
    if (progressOf(current.dx, box.current?.clientWidth ?? 0) < 1 || lockOf(current.dx, current.dy) !== 'sideways')
      return;
    const direction: Direction = current.dx > 0 ? 'right' : 'left';
    if (direction === 'right' && !canRight) onRefuse(direction);
    else onCommit(direction, current.held);
  };

  const moved = pull === null || reduced ? undefined : pull;
  const style =
    moved === undefined
      ? undefined
      : ({ '--deck-dx': `${moved.dx}px`, '--deck-pull': moved.progress } as CSSProperties);
  const direction: Direction | undefined = pull === null || pull.dx === 0 ? undefined : pull.dx > 0 ? 'right' : 'left';
  const does = direction === undefined ? 'nothing' : says(direction);

  return (
    <div
      className="fy-deck__stage"
      data-deck-stage=""
      data-reduced={reduced ? '' : undefined}
      onPointerCancel={event => end(event, true)}
      onPointerDown={event => {
        if (
          disabled ||
          composing.current ||
          typing() ||
          !isTouch(event) ||
          drag.current !== null ||
          startsOnInteractive(event.target)
        )
          return;
        // Within a thumb of the screen's edge is the phone's own back gesture: left alone.
        if (event.clientX < EDGE_PX || event.clientX > window.innerWidth - EDGE_PX) return;
        // What the card shows NOW is what this swipe is for, whatever it shows when the finger lets go; a card not read yet is no swipe.
        const held = capture();
        if (held === null) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, locked: false, held, dx: 0, dy: 0 };
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (current === null || current.id !== event.pointerId) return;
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (!current.locked) {
          const lock = lockOf(dx, dy);
          if (lock === null) return;
          // Up or down is the reader scrolling: handed to the browser, never ours.
          if (lock === 'scroll') {
            drag.current = null;
            return;
          }
          current.locked = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        // The whole path stays sideways: a touch that turns into a scroll is the reader's, and is let go.
        if (lockOf(dx, dy) === 'scroll') {
          drag.current = null;
          setPull(null);
          return;
        }
        current.dx = dx;
        current.dy = dy;
        setPull({ dx, progress: progressOf(dx, box.current?.clientWidth ?? 0) });
      }}
      onPointerUp={event => end(event, false)}
      ref={box}
      style={style}
    >
      {does === 'nothing' ? null : (
        <p
          className="fy-deck__pill"
          data-committed={pull !== null && pull.progress >= 1 ? '' : undefined}
          data-direction={direction}
          role="status"
        >
          {does === 'skip' ? <SkipForward aria-hidden="true" size={18} /> : <Clock aria-hidden="true" size={18} />}
          {does === 'skip' ? 'Skip' : 'Later'}
        </p>
      )}
      <div className="fy-deck__card" data-deck-card="">
        {children}
      </div>
    </div>
  );
}
