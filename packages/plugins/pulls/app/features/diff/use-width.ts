import { type RefObject, useEffect, useState } from 'react';

/** The width of an element, kept current. Before it can be measured (no layout yet) the window's width stands in, so the right layout draws first. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth));
  useEffect(() => {
    const element = ref.current;
    const measure = (): void => {
      const measured = element?.getBoundingClientRect().width ?? 0;
      setWidth(measured > 0 ? measured : window.innerWidth);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'function' && element !== null ? new ResizeObserver(measure) : undefined;
    if (observer !== undefined && element !== null) observer.observe(element);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [ref]);
  return width;
}
