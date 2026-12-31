import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type DrawingRoom, type DrawingTurn, pageRoom } from './drawing-room.ts';

/** How near to the screen a drawing is made. The chat scrolls inside a box of its own, which only `scrollMargin` widens; a browser without it draws what is on the screen. */
const NEAR = { rootMargin: '600px', scrollMargin: '600px' } as IntersectionObserverInit;

/** While a message arrives, every reading of it makes new blocks: one that says the same is the one that is drawn, and is not laid out again. */
export function useSameBlock<B>(block: B, said: (block: B) => unknown): B {
  const held = useRef(block);
  if (held.current !== block && JSON.stringify(said(held.current)) !== JSON.stringify(said(block)))
    held.current = block;
  return held.current;
}

/** What is drawn, and what it took: the page is counted as busy until it breathes again. */
function Counted({
  of,
  room,
  took,
  children,
}: {
  readonly of: unknown;
  readonly room: DrawingRoom;
  readonly took: (ms: number) => void;
  readonly children: ReactNode;
}) {
  const began = room.now();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the drawing of a block is the dear one, once for each block
  useLayoutEffect(() => room.later(() => took(room.now() - began), 0), [of]);
  return children;
}

/**
 * A DRAWING THAT IS DEAR FOR THE PAGE: made when it comes near the screen, one after the other, and only while the page has room for it
 * (`drawing-room.ts`). Until then a place holds about its room. One that has to wait is drawn by itself when there is room again, and has a button
 * meanwhile, which makes it at once.
 */
export function DrawnInTurn({
  of,
  what,
  room = pageRoom,
  children,
}: {
  /** What is drawn: another one is counted again. */
  readonly of: unknown;
  /** The word on the button: "chart", "animation". */
  readonly what: string;
  readonly room?: DrawingRoom | undefined;
  readonly children: ReactNode;
}) {
  const place = useRef<HTMLDivElement | null>(null);
  const turn = useRef<DrawingTurn | null>(null);
  const [state, setState] = useState<'far' | 'waits' | 'drawn'>('far');
  useEffect(() => () => turn.current?.leave(), []);
  useEffect(() => {
    const element = place.current;
    if (element === null) return undefined;
    const come = (): void => {
      turn.current ??= room.ask(free => setState(free ? 'drawn' : 'waits'));
    };
    if (typeof IntersectionObserver === 'undefined') return come();
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) come();
    }, NEAR);
    observer.observe(element);
    return () => observer.disconnect();
  }, [room]);
  if (state === 'drawn')
    return (
      <Counted
        of={of}
        room={room}
        took={ms => {
          (turn.current ?? room).took(ms);
          // Its turn is over: what it takes when it is drawn again stands in no line.
          turn.current = null;
        }}
      >
        {children}
      </Counted>
    );
  return (
    <div className="fy-hm-drawing-far" ref={place}>
      {state === 'far' ? null : (
        <button
          className="btn btn-s"
          data-fy-drawing-waits=""
          onClick={() => {
            turn.current?.leave();
            turn.current = null;
            setState('drawn');
          }}
          type="button"
        >
          {`Draw the ${what}`}
        </button>
      )}
    </div>
  );
}
