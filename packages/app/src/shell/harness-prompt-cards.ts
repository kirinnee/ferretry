/**
 * WHICH HARNESS PROMPT CARDS ARE SHOWN IN A CHAT, as the plugin that draws them says and the surfaces that would otherwise
 * say the same thing a second time read. A ferret parked on a permission prompt or one of the harness's own dialogs has
 * its card (Claude Code's panel above the composer) AND an ask in the Inbox; the chat's own asks surfaces (Asks' panel,
 * Agenda's line) leave that ask out only while the card for it is ACTUALLY SHOWN there. A card that is not (its plugin
 * off or blocked, the prompt read failed or declined, the ferret moved on) leaves the ask as the owner's only notice.
 *
 * The card's panel reports while it is mounted with a readable prompt and clears on unmount; this file holds the set and
 * tells a reader when it changes. It lives in the shell because both ends already import it: no plugin imports another.
 * A ferret is one machine's, and its id is unique across machines, so the ferret and the kind name the wait: a ferret is
 * parked on one prompt at a time. `kind` is the card's: `permission` or `dialog` (the words Asks' rule spells).
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';

const shown = new Map<string, number>();
const listeners = new Set<() => void>();

const keyOf = (ferret: string, kind: string): string => `${ferret}\u0000${kind}`;

const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

/** A card of `kind` is shown for `ferret`. Returns the call that says it is not any more (one per report, safe to repeat). */
export function reportHarnessPromptCard(ferret: string, kind: string): () => void {
  const key = keyOf(ferret, kind);
  shown.set(key, (shown.get(key) ?? 0) + 1);
  changed();
  let cleared = false;
  return () => {
    if (cleared) return;
    cleared = true;
    const left = (shown.get(key) ?? 1) - 1;
    if (left <= 0) shown.delete(key);
    else shown.set(key, left);
    changed();
  };
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The kinds of card shown for `ferret` at this moment, sorted. */
export function harnessPromptCardsOf(ferret: string | undefined): readonly string[] {
  if (ferret === undefined) return [];
  const prefix = `${ferret}\u0000`;
  return [...shown.keys()]
    .filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length))
    .sort();
}

/** The card's panel: while `on` (it holds a prompt it can read and draws it), `kind` is shown for `ferret`. */
export function useReportHarnessPromptCard(ferret: string | undefined, kind: string, on: boolean): void {
  useEffect(() => {
    if (ferret === undefined || !on) return;
    return reportHarnessPromptCard(ferret, kind);
  }, [ferret, kind, on]);
}

/** The kinds of harness prompt card shown for `ferret` right now, live. */
export function useHarnessPromptCards(ferret: string | undefined): ReadonlySet<string> {
  // A store snapshot must be stable between changes: one joined string, split back into a set only when it changes.
  const read = (): string => harnessPromptCardsOf(ferret).join('|');
  const joined = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => new Set(joined === '' ? [] : joined.split('|')), [joined]);
}
