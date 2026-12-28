/**
 * THE TAB A PHONE LEFT: on a phone a press in a tab (a task in Tasks) can lead to a page of its own, and the ferret's page is drawn anew on
 * Back. The reader comes back to the tab they pressed in, not to the chat. Kept for one visit of the address (`visit-memory.ts`), so a new
 * visit still starts on the chat; a wide window has no use for it, its column stays beside the page.
 *
 * Only a panel's own list tab comes back. A terminal or a browser page may be closed by then: those tabs return by their own lists.
 */
import { useEffect, useRef } from 'react';
import { useOptionalRouter } from '../router/router.tsx';
import { CHAT_TAB } from './ferret-workspace-model.ts';
import { leaveFor, leftBy } from './visit-memory.ts';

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
  const name = `phone-tab:${workspace}`;
  const came = useRef(entry === '' ? undefined : leftBy(entry, name));
  useEffect(() => {
    if (came.current !== undefined) {
      if (tabs.length === 0) return;
      const tab = came.current;
      came.current = undefined;
      // A tab somebody asked for meanwhile stays.
      if (shown === CHAT_TAB && typeof tab === 'string' && tabs.includes(tab)) return select(tab);
    }
    if (entry !== '') leaveFor(entry, name, shown === CHAT_TAB ? undefined : shown);
  }, [entry, name, shown, tabs, select]);
}
