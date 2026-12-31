/**
 * "RULES (N)" IN A MENU: a ferret's standing rules are listed by Asks' own panel (`RulesPanel`), which draws nothing above the message box while
 * they are shut; the item's "…" menu and the ferret's Options menu offer the way in. The panel tells this store how many rules the ferret has and
 * how to open them; a menu asks for that by ferret id and draws the entry only while there is one.
 */
import { useSyncExternalStore } from 'react';

export interface RulesEntry {
  /** The rules and notes the ferret has, as the number in "Rules (3)". */
  readonly count: number;
  readonly open: () => void;
}

const entries = new Map<string, RulesEntry>();
const listeners = new Set<() => void>();

/** Sets or (with `undefined`) takes away the entry of a ferret; called by the panel that reads the rules. */
export function publishRulesEntry(ferret: string, entry: RulesEntry | undefined): void {
  const was = entries.get(ferret);
  if (entry === undefined ? was === undefined : was?.count === entry.count && was.open === entry.open) return;
  if (entry === undefined) entries.delete(ferret);
  else entries.set(ferret, entry);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The way into a ferret's rules, or `undefined` while it has none (or none is drawn). */
export function useRulesEntry(ferret: string | undefined): RulesEntry | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (ferret === undefined ? undefined : entries.get(ferret)),
    () => undefined,
  );
}
