/**
 * WHERE A FAILED LAZY DIALOG OF A MESSAGE SAYS SO: IN THE CHAT'S OWN FLOW, ABOVE THE COMPOSER.
 *
 * "Fork from here…" in a message's menu draws its form on the page's floating surface. When its chunk does not load, a card
 * fixed to an edge of the screen covered a control whichever edge it took. The place that covers nothing is a row IN the
 * page's flow: the chat's input column, above the composer, where the question drawer and the stuck-card slot already
 * stand. The page's column draws {@link LazyNoticeHost} there, the failed piece draws its line into it, and the log above
 * shrinks by the row's height; no control is under it, and the row goes away with the piece (Dismiss, or the Reload).
 *
 * The row belongs to the chat, so it is seen where it happened and waits there: the person opened the menu in that chat, and
 * when they come back to the Chat tab the line is still in it. Nothing here follows the active tab. The OTHER way to open the
 * fork form, Options → Actions → Fork, can be used from any tab; it asks for the chunk BEFORE it draws anything
 * ({@link LazyPiece.preload}) and a failure is said by the menu's own toast, which is on screen on every tab.
 *
 * The host is found by the ferret it belongs to, not by being an ancestor: the floating surface is NOT inside the chat's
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

/** The row of the chat of `ferret` a failed dialog says so in, while that chat is drawn; else `null`. */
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
