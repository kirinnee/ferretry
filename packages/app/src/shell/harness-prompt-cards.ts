/**
 * WHICH HARNESS PROMPT CARDS ARE SHOWN IN A CHAT, as the plugin that draws them says and the surfaces that would otherwise
 * say the same thing a second time read. A ferret parked on a permission prompt or one of the harness's own dialogs has
 * its card (Claude Code's panel above the composer) AND an ask in the Inbox; the chat's own asks surfaces (Asks' panel,
 * Agenda's line) leave that ask out only while the card for it is ACTUALLY SHOWN there. A card that is not (its plugin
 * off or blocked, the prompt read failed or declined, the ferret moved on) leaves the ask as the owner's only notice.
 *
 * The card's panel reports while it is mounted with a readable prompt and clears on unmount; this file holds the set and
 * tells a reader when it changes. It lives in the shell because both ends already import it: no plugin imports another.
 * A ferret is one machine's, and its id is unique across machines, so the ferret, the kind and the PROMPT'S OWN ID name the
 * wait the card is drawn for: a reader hides only the ask for exactly that prompt, never every ask of the same kind (the
 * card's read can lag the ask list, and a ferret moves from one dialog to the next). `kind` is the card's: `permission` or
 * `dialog` (the words Asks' rule spells), or `login` for the sign-in card Logins draws for the ferret (its one prompt is
 * `sign-in`; Claude Code's own "sign-in ended" card stands back for it) and `sign-in`, whose prompt is the login that card is about; `prompt` is the id the daemon's prompt route gave the card, the one the ask's raise
 * key ends in. The spelling of the pair is private to this file: a reader asks `shows(kind, prompt)`.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';

const shown = new Map<string, number>();
const listeners = new Set<() => void>();

const cardOf = (kind: string, prompt: string): string => `${kind}\u0000${prompt}`;
const keyOf = (ferret: string, kind: string, prompt: string): string => `${ferret}\u0000${cardOf(kind, prompt)}`;

const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

/** A card of `kind` for the prompt `prompt` is shown for `ferret`. Returns the call that says it is not any more (one per report, safe to repeat). */
export function reportHarnessPromptCard(ferret: string, kind: string, prompt: string): () => void {
  const key = keyOf(ferret, kind, prompt);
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

/** The cards shown for `ferret` at this moment (each `kind` and `prompt`), sorted. */
export function harnessPromptCardsOf(
  ferret: string | undefined,
): readonly { readonly kind: string; readonly prompt: string }[] {
  if (ferret === undefined) return [];
  const prefix = `${ferret}\u0000`;
  return [...shown.keys()]
    .filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length))
    .sort()
    .map(card => {
      const cut = card.indexOf('\u0000');
      return { kind: card.slice(0, cut), prompt: card.slice(cut + 1) };
    });
}

/**
 * The card's panel: while it draws a card for the prompt `prompt` (`undefined`: it has no prompt it can read, so no card),
 * a card of `kind` for that prompt is shown for `ferret`. A card for the next prompt replaces the report at once.
 */
export function useReportHarnessPromptCard(ferret: string | undefined, kind: string, prompt: string | undefined): void {
  useEffect(() => {
    if (ferret === undefined || prompt === undefined) return;
    return reportHarnessPromptCard(ferret, kind, prompt);
  }, [ferret, kind, prompt]);
}

/** What a reader asks of the cards shown for a ferret. */
interface HarnessPromptCards {
  /** Whether a card of `kind` is shown for the prompt `prompt`. */
  shows(kind: string, prompt: string): boolean;
}

/** The harness prompt cards shown for `ferret` right now, live. */
export function useHarnessPromptCards(ferret: string | undefined): HarnessPromptCards {
  // A store snapshot must be stable between changes: one joined string, turned into the reader only when it changes.
  const read = (): string =>
    harnessPromptCardsOf(ferret)
      .map(card => cardOf(card.kind, card.prompt))
      .join('\n');
  const joined = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => {
    const cards = new Set(joined === '' ? [] : joined.split('\n'));
    return { shows: (kind, prompt) => cards.has(cardOf(kind, prompt)) };
  }, [joined]);
}
