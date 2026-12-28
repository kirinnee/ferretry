import { type RefObject, useEffect, useState } from 'react';

/** Files this far above and below what is on the screen are read already: the next one is there when the reader is. */
const AHEAD_PX = 400;
/** A file that only passes by on a long scroll is not read: it has to stay near this long. */
const STAYS_MS = 150;

/**
 * Whether a file has come near the screen, and it stays true from then on. What is drawn of a file is read from its machine or from GitHub, which
 * counts every read, so a change of 500 pictures reads the ones a reader reaches. Where nothing can be watched, everything is near.
 */
export function useNear(element: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const target = element.current;
    if (near || target === null) return undefined;
    let stays: ReturnType<typeof setTimeout> | undefined;
    const away = `${AHEAD_PX}px 0px`;
    // The files usually scroll inside a panel: `scrollMargin` is the same distance for a scroller that is not the window.
    const reach = { rootMargin: away, scrollMargin: away };
    const observer = new IntersectionObserver(entries => {
      clearTimeout(stays);
      if (entries.at(-1)?.isIntersecting === true) stays = setTimeout(() => setNear(true), STAYS_MS);
    }, reach);
    observer.observe(target);
    return () => {
      clearTimeout(stays);
      observer.disconnect();
    };
  }, [element, near]);
  return near;
}

/** Runs what it is given, at most `most` at once, in the order it was asked. */
export function fewAtOnce(most: number): <T>(work: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async work => {
    if (running >= most) await new Promise<void>(go => waiting.push(go));
    else running += 1;
    try {
      return await work();
    } finally {
      // The place goes straight to the next one, so nobody who comes in between takes it.
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
}
