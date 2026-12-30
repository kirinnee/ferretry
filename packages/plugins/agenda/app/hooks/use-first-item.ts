/**
 * A FERRET'S PAGE OPENS ITS FIRST ITEM (`lib/first-item.ts`): once per opening of the ferret, while something needs the person, until they answer
 * or press Later. It never opens over somebody who is typing, reading or in a call; it waits for the machine's own list; and what is said once
 * (opened, or the chat for good) is not said again until the person has left this ferret and comes again (the panel is keyed by the ferret).
 */

import { useEffect, useRef } from 'react';
import type { AskRow } from '../../contract/index.ts';
import { ferretPass } from '../lib/ferret-pass.ts';
import { arriving, askMayOpen, leaving, markOpenedByItself, markSpoken } from '../lib/first-item.ts';

/** What a person does when they act on the page, as the browser says it. A scroll alone is not one: the chat scrolls itself as it draws. */
const ACTS = ['keydown', 'pointerdown', 'touchstart', 'wheel', 'input'] as const;

/** A wheel that lands this soon after the page opened is the last of the press that opened it (a Mac keeps the list of ferrets rolling a moment): not an act. */
const ROLLING_ON_MS = 300;

const typing = (): boolean => {
  const at = document.activeElement;
  return (
    at instanceof HTMLElement &&
    (at.isContentEditable || at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement)
  );
};

export function useFirstItem(options: {
  /** This ferret, on this machine: the opening's name. */
  readonly ferret: string;
  /** The list is the machine's own answer. */
  readonly settled: boolean;
  /** The first item that needs the person. */
  readonly item: AskRow | undefined;
  /** The address names nothing but the ferret's own page; asked at the moment of deciding. */
  readonly bare: () => boolean;
  /** A call or a dictation runs. */
  readonly busy: boolean;
  /** The address is still somewhere of this ferret (its page, or one of its items over it), asked when its page has gone. */
  readonly stillHere: () => boolean;
  /** This panel stands where nothing may open by itself (an item's own box). */
  readonly off?: boolean;
  readonly open: (row: AskRow) => void;
}): void {
  // A page that comes for a ferret that already had its word a moment ago is the same opening (the chat's page was drawn anew under an item).
  // So is one that comes at the end of his way through this ferret's items: he had opened the item by its own address, with no chat under it.
  const done = useRef(arriving(options.ferret) || ferretPass.of(options.ferret)?.ended === true);
  const born = useRef(performance.now());
  const touched = useRef(false);
  const latest = useRef(options);
  latest.current = options;
  const decide = (): void => {
    const now = latest.current;
    const word = askMayOpen({
      done: done.current || now.off === true,
      settled: now.settled,
      bare: now.bare(),
      busy: now.busy,
      touched: touched.current,
      editing: typing(),
      hidden: document.visibilityState === 'hidden',
      item: now.item,
      waitedMs: performance.now() - born.current,
    });
    if (word === 'wait') return;
    done.current = true;
    markSpoken(now.ferret);
    if (word === 'open' && now.item !== undefined) {
      markOpenedByItself(now.item.id);
      now.open(now.item);
    }
  };
  // Anything the person does on this ferret's page before it opens takes the opening away for good.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `decide` reads the latest options by ref, so the listeners are set once
  useEffect(() => {
    const came = performance.now();
    // He comes to this ferret anew: what he skipped the last time stands in the row again.
    if (!done.current && latest.current.off !== true) ferretPass.again(latest.current.ferret);
    const act = (event: Event): void => {
      if (event.type === 'wheel' && performance.now() - came < ROLLING_ON_MS) return;
      touched.current = true;
    };
    for (const name of ACTS) document.addEventListener(name, act, { capture: true, passive: true });
    const seen = (): void => decide();
    document.addEventListener('visibilitychange', seen);
    return () => {
      const { ferret, stillHere } = latest.current;
      leaving(ferret, stillHere);
      if (!stillHere()) ferretPass.again(ferret);
      for (const name of ACTS) document.removeEventListener(name, act, { capture: true });
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again whenever what it depends on moves
  useEffect(decide, [options.settled, options.item?.id, options.busy, options.off]);
}
