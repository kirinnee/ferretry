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
 * A row only takes a notice while its panel is ON SCREEN. On a phone the chat stays mounted behind another tab with
 * `display: none`; a line drawn into it then would be invisible where the person is (Options → Actions → Fork from the Files
 * tab), so a hidden row is no host: {@link useNoticeHostHidden} says so, and the line is a card fixed to the bottom of the
 * screen where the person is. (Where the piece stands is the page's floating surface, below the app's non-scrolling frame.)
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

/** Whether no ancestor of `element` (itself included) is `display: none`: the row can be seen by whoever opened the dialog. */
const shown = (element: HTMLElement): boolean => {
  for (let node: HTMLElement | null = element; node !== null; node = node.parentElement)
    if (getComputedStyle(node).display === 'none') return false;
  return true;
};

const rowOf = (ferret: string | undefined): HTMLElement | null => {
  const row = ferret === undefined ? undefined : hosts.get(ferret);
  return row !== undefined && shown(row) ? row : null;
};

/** Whether the chat of `ferret` has a row that is not on screen (its panel is behind another tab). */
export const useNoticeHostHidden = (ferret: string | undefined): boolean =>
  useSyncExternalStore(subscribe, () => {
    const row = ferret === undefined ? undefined : hosts.get(ferret);
    return row !== undefined && !shown(row);
  });

/** The row of the chat of `ferret` a failed dialog says so in, while that chat is on screen; else `null`. */
export const useNoticeHost = (ferret: string | undefined): HTMLElement | null =>
  useSyncExternalStore(subscribe, () => rowOf(ferret));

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
