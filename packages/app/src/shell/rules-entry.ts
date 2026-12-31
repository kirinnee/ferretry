/**
 * "RULES (N)" IN A MENU: a ferret's standing rules are listed by Asks' own panel (`RulesPanel`), which draws nothing above the message box while
 * they are shut; the item's "…" menu and the ferret's Options menu offer the way in. A panel tells this store how many rules the ferret has and
 * how to open them; a menu asks for that by ferret id and draws the entry only while there is one.
 *
 * MORE THAN ONE PANEL of a ferret may stand on the page (its chat's, and the chat's second one under an open item): each puts in an entry of its
 * own, the one that came last is asked, and a panel that goes takes away only its own, so the way in never goes with a panel that is left.
 */
import { useSyncExternalStore } from 'react';

export interface RulesEntry {
  /** The rules and notes the ferret has, as the number in "Rules (3)". */
  readonly count: number;
  readonly open: () => void;
}

/** The entries of each ferret, oldest first: a panel that publishes again moves to the end. */
const entries = new Map<string, Map<symbol, RulesEntry>>();
const listeners = new Set<() => void>();

const tell = (): void => {
  for (const listener of listeners) listener();
};

/** Puts in the entry of ONE panel of a ferret; the returned function takes away that entry and no other. */
export function publishRulesEntry(ferret: string, entry: RulesEntry): () => void {
  const key = Symbol('rules-entry');
  const own = entries.get(ferret) ?? new Map<symbol, RulesEntry>();
  own.set(key, entry);
  entries.set(ferret, own);
  tell();
  return () => {
    const held = entries.get(ferret);
    if (held === undefined || !held.delete(key)) return;
    if (held.size === 0) entries.delete(ferret);
    tell();
  };
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const newest = (ferret: string | undefined): RulesEntry | undefined => {
  const own = ferret === undefined ? undefined : entries.get(ferret);
  if (own === undefined) return undefined;
  let last: RulesEntry | undefined;
  for (const entry of own.values()) last = entry;
  return last;
};

/** The way into a ferret's rules, or `undefined` while it has none (or none is drawn). */
export function useRulesEntry(ferret: string | undefined): RulesEntry | undefined {
  return useSyncExternalStore(
    subscribe,
    () => newest(ferret),
    () => undefined,
  );
}
