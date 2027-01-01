import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** How near to the screen a part is drawn. The chat scrolls inside a box of its own, which only `scrollMargin` widens; a browser without it draws what is on the screen. */
const NEAR = { rootMargin: '600px', scrollMargin: '600px' } as IntersectionObserverInit;

/** Those that came near and are not drawn yet, in the order they came. One is drawn at a time, and the page answers a touch before the next. */
const coming: (() => void)[] = [];
let drawing = false;
function next(): void {
  if (drawing) return;
  const draw = coming.shift();
  if (draw === undefined) return;
  drawing = true;
  draw();
}
function drawn(): void {
  drawing = false;
  next();
}

/** What is drawn now: the next one's turn comes when it stands, or when it is gone before that. */
function Turn({ children }: { readonly children: ReactNode }) {
  useLayoutEffect(() => {
    setTimeout(drawn, 0);
  }, []);
  return children;
}

/**
 * A PART THAT DURIAN LAYS OUT ON THE PAGE'S OWN THREAD is drawn when it comes near the screen, so a long text costs its opening nothing, and two that
 * come near at once are drawn in two goes. Nobody waits for it and nobody is asked: until then a place holds about its room.
 */
export function DrawnNearScreen({ children }: { readonly children: ReactNode }) {
  const place = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = place.current;
    if (element === null) return undefined;
    const draw = (): void => setNear(true);
    const come = (): void => {
      if (coming.includes(draw)) return;
      coming.push(draw);
      next();
    };
    const leave = (): void => {
      const at = coming.indexOf(draw);
      if (at >= 0) coming.splice(at, 1);
    };
    if (typeof IntersectionObserver === 'undefined') {
      come();
      return leave;
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      come();
    }, NEAR);
    observer.observe(element);
    return () => {
      observer.disconnect();
      leave();
    };
  }, []);
  return near ? <Turn>{children}</Turn> : <div className="fy-hm-drawing-far" ref={place} />;
}
