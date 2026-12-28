/**
 * SEEN IS WHAT WAS REALLY ON THE SCREEN: most of the row inside the window, the page in front, and then left (another filter, another page, the app
 * put away). Never by time alone, and never a row that only stands further down.
 */

import { type RefObject, useEffect, useMemo, useRef } from 'react';
import type { AskFull } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { forgetOpenedByItself, openedByItself } from '../lib/first-item.ts';
import { SeenNotices } from '../lib/notices-act.ts';

/** How much of a row must be inside the window. */
const MOST_OF_IT = 0.6;

const inFront = (): boolean => document.visibilityState === 'visible';

/** Calls `left` when the page goes out of sight and when the screen is left; `back` when it is in front again. */
const useLeaving = (active: boolean, seen: SeenNotices, back: () => void): void => {
  const again = useRef(back);
  again.current = back;
  useEffect(() => {
    if (!active) return;
    const moved = (): void => (inFront() ? again.current() : seen.left());
    document.addEventListener('visibilitychange', moved);
    return () => {
      document.removeEventListener('visibilitychange', moved);
      seen.left();
    };
  }, [active, seen]);
};

/** A list: every row in `box` that carries `data-told` (its version) beside its `data-ask`. `drawn` changes when those rows do. */
export function useSeenRows(
  runtime: AgendaRuntime,
  box: RefObject<HTMLElement | null>,
  drawn: string,
  active: boolean,
): void {
  const seen = useMemo(() => new SeenNotices(runtime), [runtime]);
  const inside = useRef(new Set<Element>());
  const show = (row: Element): void => {
    const id = row.getAttribute('data-ask');
    const version = Number(row.getAttribute('data-told'));
    if (id !== null && version > 0 && inFront()) seen.show(id, version);
  };
  const showIt = useRef(show);
  showIt.current = show;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rows are watched again when their ids or versions change
  useEffect(() => {
    // A browser that cannot say what is on the screen marks nothing in a list: opening the notice still does.
    if (!active || box.current === null || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          // Not `isIntersecting`: that is true for a strip of a row too, and the first call comes for every row whatever the threshold.
          if (entry.intersectionRatio < MOST_OF_IT) {
            inside.current.delete(entry.target);
            continue;
          }
          inside.current.add(entry.target);
          showIt.current(entry.target);
        }
      },
      { threshold: MOST_OF_IT },
    );
    for (const row of box.current.querySelectorAll('[data-told]')) watch.observe(row);
    return () => {
      watch.disconnect();
      inside.current.clear();
    };
  }, [active, drawn, box]);
  useLeaving(active, seen, () => {
    for (const row of inside.current) show(row);
  });
}

/** One notice on its own page: opened is seen, once the page is left. */
export function useSeenPage(runtime: AgendaRuntime, ask: AskFull | undefined): void {
  const seen = useMemo(() => new SeenNotices(runtime), [runtime]);
  const told = ask?.told === true && ask.state === 'open';
  // A page that opened by itself is not "seen" by that alone: the person did not choose it, and has not yet read it.
  const id = told && !openedByItself(ask.id) ? ask.id : undefined;
  const version = told ? ask.version : undefined;
  const show = (): void => {
    if (id !== undefined && version !== undefined && inFront()) seen.show(id, version);
  };
  const showIt = useRef(show);
  showIt.current = show;
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown again when the notice or its words change
  useEffect(() => showIt.current(), [id, version]);
  // The page is closed: what opened by itself is an ordinary item from now on, and seen as one when the person opens it by a press.
  const opened = told ? ask.id : undefined;
  useEffect(
    () => () => {
      if (opened !== undefined) forgetOpenedByItself(opened);
    },
    [opened],
  );
  useLeaving(told, seen, show);
}
