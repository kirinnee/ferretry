import { scrollerOf } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * How near to what is read a part is drawn: out of sight, so the browser holds the line that is read while the part takes its real height. It is
 * measured around the box that scrolls. Around the window it is lost: the chat's box has a soft edge (a mask), which cuts off all that lies outside.
 */
const NEAR = '600px';

type Draw = () => void;
/** Those that came near and are not drawn yet, in the order they came, and the one that is drawn now. The page answers a touch before the next. */
const coming: Draw[] = [];
let drawing: Draw | undefined;
function next(): void {
  if (drawing !== undefined) return;
  drawing = coming.shift();
  drawing?.();
}
/** `draw` stands, or its place is gone: the next one's turn, when it was this one's. */
function done(draw: Draw): void {
  const at = coming.indexOf(draw);
  if (at >= 0) coming.splice(at, 1);
  if (drawing !== draw) return;
  drawing = undefined;
  next();
}

/** What is drawn now. It stands when this is laid out. */
function Turn({ over, children }: { readonly over: () => void; readonly children: ReactNode }) {
  useLayoutEffect(() => {
    setTimeout(over, 0);
  }, [over]);
  return children;
}

/**
 * A PART THAT DURIAN LAYS OUT ON THE PAGE'S OWN THREAD is drawn when it comes near the screen, so a long text costs its opening nothing, and two that
 * come near at once are drawn in two goes. Nobody waits for it and nobody is asked: until then a place holds about its room.
 */
export function DrawnNearScreen({ children }: { readonly children: ReactNode }) {
  const place = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  const [draw] = useState<Draw>(() => () => setNear(true));
  const over = useCallback(() => done(draw), [draw]);
  useEffect(() => {
    const element = place.current;
    if (element === null) return over;
    const come = (): void => {
      coming.push(draw);
      next();
    };
    if (typeof IntersectionObserver === 'undefined') {
      come();
      return over;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        come();
      },
      { root: scrollerOf(element), rootMargin: NEAR },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      over();
    };
  }, [draw, over]);
  return near ? <Turn over={over}>{children}</Turn> : <div className="fy-hm-drawing-far" ref={place} />;
}
