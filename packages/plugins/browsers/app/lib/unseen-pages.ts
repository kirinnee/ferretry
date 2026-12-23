/**
 * WHICH PAGES A FERRET OPENED THAT THIS SCREEN HAS NOT SHOWN YET, per ferret on a machine: what a page's tab marks as "new" and
 * what the ferret's row and the closed column say.
 *
 * It is DERIVED from the last list, so the order in which an event and a list arrive does not matter:
 *   a page is new when the list shows it, the daemon says a FERRET opened it (`openedBy.by === 'agent'`), and this screen has not
 *   shown it (its tab was never selected, it was not in the first list this page load read).
 * The one thing kept is `seen`: ids already shown, plus the first list's (a page that was open before this page load is not
 * "new" after a reload: the mark is a hint, not a record, and nothing is stored on the device).
 *
 * The daemon's `opened` event is only a wake-up, for a page no list has shown yet (no Browser panel is mounted, or the answer was
 * asked for before the page existed). It carries the mark ("pending") until the next list that was ASKED FOR AFTER the event: from
 * then on the list alone decides, so a page that closed quickly cannot leave a mark behind. Where no list is ever read, the row's
 * mark goes when the person opens the panel (the shell's own rule) or a close event for the page comes.
 */

import { useSyncExternalStore } from 'react';
import type { BrowserPageSummary } from '../../contract/wire/browser.ts';

const keyOf = (daemon: string, ferret: string): string => `${daemon}\u0000${ferret}`;

interface Ledger {
  /** Shown to the person on this screen, or part of the first list: never new. */
  readonly seen: Set<string>;
  /** Told by an event, with the event's number, and not yet settled by a list asked for after it. */
  readonly pending: Map<string, number>;
  /** The ferret's own pages in the last list. */
  listed: ReadonlySet<string>;
  /** How many `opened` events this screen has heard for the ferret: a read stamps itself with it when it STARTS. */
  heard: number;
  baselined: boolean;
  /** What the hook last handed out, so its snapshot is stable between changes. */
  snapshot: ReadonlySet<string>;
}

const ledgers = new Map<string, Ledger>();
const listeners = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();

const ledger = (daemon: string, ferret: string): Ledger => {
  const key = keyOf(daemon, ferret);
  let found = ledgers.get(key);
  if (found === undefined) {
    found = { seen: new Set(), pending: new Map(), listed: NONE, heard: 0, baselined: false, snapshot: NONE };
    ledgers.set(key, found);
  }
  return found;
};

/** The new pages: what an event told and no list has settled, and what the last list shows that was never shown. */
const derive = (held: Ledger): ReadonlySet<string> => {
  const found = new Set<string>(held.pending.keys());
  for (const id of held.listed) if (!held.seen.has(id)) found.add(id);
  return found;
};

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every(id => b.has(id));

/** Takes the new set again; true when it changed (and tells the hooks), and `emptied` when it went from some to none. */
const settle = (held: Ledger): { readonly changed: boolean; readonly emptied: boolean } => {
  const next = derive(held);
  if (same(next, held.snapshot)) return { changed: false, emptied: false };
  const emptied = held.snapshot.size > 0 && next.size === 0;
  held.snapshot = next.size === 0 ? NONE : next;
  for (const listener of [...listeners]) listener();
  return { changed: true, emptied };
};

/** How many `opened` events this screen has heard for the ferret: stamp a read with it when the read starts. */
export function eventsHeard(daemon: string, ferret: string): number {
  return ledger(daemon, ferret).heard;
}

/**
 * The daemon said a ferret opened this page (a wake-up): it is new until a later list settles it, or its tab is shown. True when
 * the page is now new; false for one this screen has already shown (the row must not be marked for it).
 */
export function noteOpened(daemon: string, ferret: string, page: string): boolean {
  const held = ledger(daemon, ferret);
  held.heard += 1;
  if (held.seen.has(page)) return false;
  held.pending.set(page, held.heard);
  settle(held);
  return true;
}

/**
 * A page closed: it is forgotten. True when it was the last new page, so the row and toggle marks have nothing left to point at.
 */
export function noteGone(daemon: string, ferret: string, page: string): boolean {
  const held = ledgers.get(keyOf(daemon, ferret));
  if (held === undefined) return false;
  held.pending.delete(page);
  held.seen.delete(page);
  if (held.listed.has(page)) held.listed = new Set([...held.listed].filter(id => id !== page));
  return settle(held).emptied;
}

/** The person looked at this page (its tab is selected): it is shown, and a late `opened` for it does not bring the mark back. */
export function noteSeen(daemon: string, ferret: string, page: string): void {
  const held = ledger(daemon, ferret);
  held.seen.add(page);
  held.pending.delete(page);
  settle(held);
}

/**
 * What a read listed. `askedAt` is `eventsHeard` as it stood when that read STARTED: an event after it is not settled by this
 * list (the list may predate the page), an event at or before it is, whether or not the page is in it. The first list is the
 * baseline (everything in it is seen), except what an event had told before it was asked for. True when this read took away the
 * LAST new page, so the caller can take the row's mark back.
 */
export function notePagesListed(
  daemon: string,
  ferret: string,
  pages: readonly BrowserPageSummary[],
  askedAt: number,
): boolean {
  const held = ledger(daemon, ferret);
  const present = new Set(pages.map(page => page.id));
  const told = new Set(held.pending.keys());
  for (const [id, number] of held.pending) if (number <= askedAt) held.pending.delete(id);
  if (!held.baselined) for (const page of pages) if (!told.has(page.id)) held.seen.add(page.id);
  held.baselined = true;
  // A page that left a list asked for after everything heard is gone for good; an older list says nothing of a page.
  if (askedAt >= held.heard)
    for (const id of [...held.seen]) if (!present.has(id) && !held.pending.has(id)) held.seen.delete(id);
  held.listed = new Set(pages.filter(page => page.openedBy?.by === 'agent').map(page => page.id));
  return settle(held).emptied;
}

/** The pages of this ferret that are new, as a stable set between changes. */
export function useUnseenPages(daemon: string, ferret: string): ReadonlySet<string> {
  const read = (): ReadonlySet<string> => ledgers.get(keyOf(daemon, ferret))?.snapshot ?? NONE;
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
