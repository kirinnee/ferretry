/**
 * WATCHES A FERRET'S CHAT FOR AN ITEM THAT COMES (`lib/item-comes.ts`): one that needs the person now and did not a moment ago. What stood in the first
 * list is not one (`use-first-item.ts` has it), nor is one that is back only because the person took their answer back or the machine did not take it.
 * Each has one word, `open` or `number`; a question asked anew on an answered item is a new one.
 */

import { useEffect, useRef } from 'react';
import type { AskRow } from '../../contract/index.ts';
import { markOpenedByItself, oldestFirst } from '../lib/first-item.ts';
import { type ComingNow, mayStandUp, QUIET_MS } from '../lib/item-comes.ts';

const ACTS = ['keydown', 'pointerdown', 'touchstart', 'touchmove', 'wheel', 'input'] as const;

const OPEN_WINDOW = '[role="dialog"], [aria-modal="true"], dialog[open], [role="menu"], [role="listbox"]';
const windowOpen = (): boolean =>
  [...document.querySelectorAll(OPEN_WINDOW)].some(each => each.checkVisibility?.() !== false);

/** The caret in a field outside `box`: a terminal, a search, a form. */
const writesElsewhere = (box: Element | null): boolean => {
  const at = document.activeElement;
  return (
    at instanceof HTMLElement &&
    (at.isContentEditable || at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement) &&
    box?.contains(at) !== true
  );
};

export function useItemComes(options: {
  /** What needs the person, from the machine's own list; `undefined` while that is not known. */
  readonly needs: readonly AskRow[] | undefined;
  /** The newest moment in a list that is not read to its end: an item from before it was there already, on a page that was not read. */
  readonly cutAt: string | undefined;
  /** It is back because its answer was taken back or refused. */
  readonly isBack: (row: AskRow) => boolean;
  readonly bare: () => boolean;
  readonly busy: boolean;
  /** The chat's message box, and whether something waits in it. */
  readonly box: () => { readonly place: Element | null; readonly holds: boolean };
  /** This panel stands where nothing may open by itself (an item's own box). */
  readonly off: boolean;
  readonly open: (row: AskRow) => void;
}): void {
  const latest = useRef(options);
  latest.current = options;
  const known = useRef<ReadonlySet<string> | undefined>(undefined);
  const unreadTo = useRef<string | undefined>(undefined);
  const waiting = useRef(new Set<string>());
  const since = useRef(0);
  const touched = useRef(performance.now());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const decide = (): void => {
    clearTimeout(timer.current);
    const now = latest.current;
    const row = oldestFirst((now.needs ?? []).filter(each => waiting.current.has(each.id)))[0];
    if (row === undefined) {
      // Answered on another device meanwhile. While the list is not known nothing is said yet.
      if (now.needs !== undefined) waiting.current.clear();
      return;
    }
    const at = performance.now();
    const box = now.box();
    const facts: ComingNow = {
      hidden: document.visibilityState === 'hidden',
      bare: now.bare(),
      busy: now.busy,
      writing: box.holds || writesElsewhere(box.place),
      reading: document.querySelector('[data-reader-above]') !== null || getSelection()?.isCollapsed === false,
      window: windowOpen(),
      quietMs: at - touched.current,
      sinceMs: at - since.current,
    };
    const word = mayStandUp(facts);
    if (word === 'wait') {
      if (!facts.hidden) timer.current = setTimeout(decide, Math.max(QUIET_MS - facts.quietMs, 50));
      return;
    }
    waiting.current.clear();
    if (word === 'number') return;
    markOpenedByItself(row.id);
    now.open(row);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `decide` reads the latest options by ref, so the listeners are set once
  useEffect(() => {
    const act = (): void => {
      touched.current = performance.now();
    };
    for (const name of ACTS) document.addEventListener(name, act, { capture: true, passive: true });
    const seen = (): void => {
      if (document.visibilityState !== 'hidden') since.current = performance.now();
      decide();
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      clearTimeout(timer.current);
      for (const name of ACTS) document.removeEventListener(name, act, { capture: true });
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);
  const ids = options.needs?.map(row => row.id).join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked when what needs the person changes, and by nothing else
  useEffect(() => {
    const { needs, cutAt, isBack, off } = latest.current;
    if (needs === undefined || off) return;
    const before = known.current;
    const old = unreadTo.current;
    known.current = new Set(needs.map(row => row.id));
    unreadTo.current = cutAt;
    if (before === undefined) return;
    const came = needs.filter(row => !before.has(row.id) && !isBack(row) && (old === undefined || row.at > old));
    if (came.length > 0) since.current = performance.now();
    for (const row of came) waiting.current.add(row.id);
    decide();
  }, [ids, options.off, options.cutAt]);
}
