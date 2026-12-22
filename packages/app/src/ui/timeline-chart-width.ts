/** The width in pixels of an element, kept current while it is resized; `0` until it is first measured (and where there is no ResizeObserver). */
import { type RefObject, useLayoutEffect, useState } from 'react';

export function useElementWidth(target: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = target.current;
    if (node === null) return;
    const measure = (): void => setWidth(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [target]);
  return width;
}
