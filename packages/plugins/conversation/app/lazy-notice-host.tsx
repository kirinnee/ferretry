/**
 * WHERE A FAILED LAZY DIALOG SAYS SO: IN THE CHAT'S OWN FLOW, ABOVE THE COMPOSER.
 *
 * The fork form is drawn on the page's floating surface (from the header's Actions row or a message's menu). When its chunk
 * does not load, a card of its own fixed to an edge of the screen covered a control whichever edge it took: the header's
 * Options at the top, the editor and Send at the bottom. The place that covers nothing is a row IN the page's flow: the
 * chat's input column, above the composer, where the question drawer and the stuck-card slot already stand. The page's
 * column draws {@link LazyNoticeHost} there, the failed piece draws its line into it, and the log above shrinks by the
 * row's height; no control is under it, and the row goes away with the piece (Dismiss, or the Reload).
 *
 * The host is found by the ferret it belongs to, not by being an ancestor: the header's menu is NOT inside the chat's
 * column in the React tree. A piece with no host (a suite, a screen that is not a chat) draws its line where it stands.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';

const hosts = new Map<string, HTMLElement>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

/** The row of the chat of `ferret` a failed dialog says so in; absent, `null`. */
export const useNoticeHost = (ferret: string | undefined): HTMLElement | null =>
  useSyncExternalStore(subscribe, () => (ferret === undefined ? null : (hosts.get(ferret) ?? null)));

/** A box with no layout of its own: whatever is drawn into it is a child of the column it stands in. */
export function LazyNoticeHost({ ferret }: { readonly ferret: string }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (element === null) return;
    hosts.set(ferret, element);
    changed();
    return () => {
      if (hosts.get(ferret) === element) hosts.delete(ferret);
      changed();
    };
  }, [element, ferret]);
  return <div className="contents" data-lazy-notices="" ref={setElement} />;
}
