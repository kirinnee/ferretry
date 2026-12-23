/**
 * WHICH PAGES A FERRET OPENED THAT NOBODY HAS LOOKED AT YET, per ferret on a machine: what the page's tab marks as "new".
 * Kept in this app session only (a reload starts every page as seen: the daemon records no "looked at"), and small: one id per
 * page, dropped when the page is looked at or gone.
 *
 * Two ways a page becomes unseen, both a FERRET's (a person's own page is looked at by being opened):
 *  - the agent tool's `opened` event, noted by the app-wide listener even while no Browser panel is mounted;
 *  - a page that first shows in the list AFTER the panel read it once and that the daemon says a ferret opened
 *    (`openedBy.by === 'agent'`: the ferret's own `fy browser open`, which sends no event). A page that is already in the first
 *    list is not marked: the person had no way to look at it yet and a list cannot say when it opened.
 * A page is looked at when its tab is selected.
 */

import { useSyncExternalStore } from 'react';
import type { BrowserPageSummary } from '../../contract/wire/browser.ts';

const keyOf = (daemon: string, ferret: string): string => `${daemon}\u0000${ferret}`;

interface Ledger {
  /** Pages known when the panel first read the list, and every page noted since: never marked just for being listed. */
  readonly known: Set<string>;
  readonly unseen: Set<string>;
  baselined: boolean;
}

const ledgers = new Map<string, Ledger>();
const listeners = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();
let version = 0;
const snapshots = new Map<string, { readonly version: number; readonly value: ReadonlySet<string> }>();

const ledger = (daemon: string, ferret: string): Ledger => {
  const key = keyOf(daemon, ferret);
  let found = ledgers.get(key);
  if (found === undefined) {
    found = { known: new Set(), unseen: new Set(), baselined: false };
    ledgers.set(key, found);
  }
  return found;
};

const changed = (): void => {
  version += 1;
  for (const listener of [...listeners]) listener();
};

/** The agent tool opened this page: it is new until its tab is selected. */
export function noteOpened(daemon: string, ferret: string, page: string): void {
  const held = ledger(daemon, ferret);
  held.known.add(page);
  if (held.unseen.has(page)) return;
  held.unseen.add(page);
  changed();
}

/** A page closed: it is no longer new. True when it WAS new and it was the last one, so the row and toggle marks have nothing left to point at. */
export function noteGone(daemon: string, ferret: string, page: string): boolean {
  const held = ledgers.get(keyOf(daemon, ferret));
  if (held === undefined) return false;
  held.known.delete(page);
  if (!held.unseen.delete(page)) return false;
  changed();
  return held.unseen.size === 0;
}

/** The person looked at this page (its tab was selected, or it was closed): the mark goes. */
export function noteSeen(daemon: string, ferret: string, page: string): void {
  const held = ledgers.get(keyOf(daemon, ferret));
  if (held === undefined || !held.unseen.delete(page)) return;
  changed();
}

/** What the panel read: pages that are gone are forgotten, the first read is the baseline, and a page a ferret opened since is new. */
export function notePagesListed(daemon: string, ferret: string, pages: readonly BrowserPageSummary[]): void {
  const held = ledger(daemon, ferret);
  const present = new Set(pages.map(page => page.id));
  let moved = false;
  for (const id of [...held.unseen]) {
    if (!present.has(id)) {
      held.unseen.delete(id);
      moved = true;
    }
  }
  for (const id of [...held.known]) if (!present.has(id)) held.known.delete(id);
  for (const page of pages) {
    if (held.known.has(page.id)) continue;
    held.known.add(page.id);
    if (held.baselined && page.openedBy?.by === 'agent') {
      held.unseen.add(page.id);
      moved = true;
    }
  }
  held.baselined = true;
  if (moved) changed();
}

/** The pages of this ferret that are new, as a stable set between changes. */
export function useUnseenPages(daemon: string, ferret: string): ReadonlySet<string> {
  const key = keyOf(daemon, ferret);
  const read = (): ReadonlySet<string> => {
    const held = ledgers.get(key);
    if (held === undefined || held.unseen.size === 0) return NONE;
    const cached = snapshots.get(key);
    if (cached !== undefined && cached.version === version) return cached.value;
    const value: ReadonlySet<string> = new Set(held.unseen);
    snapshots.set(key, { version, value });
    return value;
  };
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read,
    read,
  );
}
