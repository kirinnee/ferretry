/**
 * THE TAB A PHONE LEFT: on a phone a press in a tab (a task in Tasks) can lead to a page of its own, and the ferret's page is drawn anew on
 * Back. The reader comes back to the tab they pressed in, not to the chat. Kept in memory for one visit of the address (its history entry),
 * so a new visit still starts on the chat; a wide window has no use for it, its column stays beside the page.
 *
 * Only a panel's own list tab comes back. A terminal or a browser page may be closed by then: those tabs return by their own lists.
 */
import { useEffect, useRef } from 'react';
import { useOptionalRouter } from '../router/router.tsx';
import { CHAT_TAB } from './ferret-workspace-model.ts';

/** How many visits are kept; the oldest goes first. */
const KEPT = 50;
const left = new Map<string, string>();

const leave = (visit: string, tab: string): void => {
  left.delete(visit);
  if (tab === CHAT_TAB) return;
  left.set(visit, tab);
  const oldest = left.keys().next();
  if (left.size > KEPT && oldest.done !== true) left.delete(oldest.value);
};

export function usePhoneTabPlace(at: {
  /** The workspace: `computer:ferret`. */
  readonly workspace: string;
  /** The tab on show ({@link CHAT_TAB} for the chat). */
  readonly shown: string;
  /** The tabs that may come back, by key; empty until the panels are read. */
  readonly tabs: readonly string[];
  readonly select: (tab: string) => void;
}): void {
  const { workspace, shown, tabs, select } = at;
  const entry = useOptionalRouter()?.entryKey ?? '';
  const visit = `${entry}\n${workspace}`;
  const came = useRef(entry === '' ? undefined : left.get(visit));
  useEffect(() => {
    if (came.current !== undefined) {
      if (tabs.length === 0) return;
      const tab = came.current;
      came.current = undefined;
      // A tab somebody asked for meanwhile stays.
      if (shown === CHAT_TAB && tabs.includes(tab)) return select(tab);
    }
    if (entry !== '') leave(visit, shown);
  }, [entry, visit, shown, tabs, select]);
}
