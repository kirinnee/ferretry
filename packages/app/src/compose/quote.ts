/**
 * Quote a transcript selection into the composer.
 *
 * The reader highlights transcript text and picks "Quote"; the selection is
 * wrapped as a markdown blockquote and dropped into the composer as the start of
 * a reply. Two halves, deliberately split:
 *
 *   PURE      — toBlockquote / composeQuotedDraft turn selected text into the
 *               exact new draft string, asserted with plain data.
 *   DELIVERY  — a registry of mounted composers, keyed by `(daemonId,
 *               ferretId)`, that the quote action asks for the pane it came
 *               from.
 *
 * WHY A REGISTRY RATHER THAN kteam's DOM WRITE. kteam's original found the one
 * `textarea[aria-label="Message"]` not inside an `aria-hidden` ancestor, then
 * drove React's value tracker through the prototype value setter and dispatched a
 * synthetic `input` event — because the draft lived in the page component, which
 * that feature did not own. In Ferretry the composer owns its own draft state
 * (Conversation's `Composer`), so it can publish a first-class
 * insert instead: no DOM scraping, no synthetic events, no dependence on an
 * `aria-label` string as a selector.
 *
 * WHY THE SCOPE IS EXPLICIT. kteam had exactly one live composer and could guess
 * "the foreground one" from `aria-hidden`. Here, retained background panes keep
 * their composers mounted, and two panes can belong to DIFFERENT daemons — so a
 * guess could deliver a quote into another daemon's ferret. Every target
 * registers under its full `(daemonId, ferretId)` scope and the quote is
 * delivered to that scope only, defaulting to the declared foreground pane.
 *
 * THE SELECTION IS READ BY THE CALLER, BEFORE THIS RUNS. Focusing the composer
 * collapses a live selection, so the caller captures the text at the moment the
 * menu opens and passes it in — nothing here reads the selection itself.
 */

import { type DaemonFerretScope, daemonFerretKey, getForegroundPinScope } from './ferret-scope.ts';

/**
 * Wrap text as a markdown blockquote: every line (including blank ones, so the
 * quote reads as one block) gets a `> ` prefix. Trailing whitespace on the whole
 * selection is trimmed first; interior blank lines are preserved. Returns '' for
 * empty/whitespace-only input, so a caller can cheaply skip a no-op.
 */
export const toBlockquote = (text: string): string => {
  const trimmed = text.replace(/\s+$/u, '');
  if (trimmed.trim().length === 0) return '';
  return trimmed
    .split('\n')
    .map(line => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
};

/**
 * The new composer value after quoting `selection` into an existing `draft`.
 *
 * A blockquote followed by a blank line, so the reader's reply starts on a fresh
 * line below it. When the composer already holds a draft, the quote is appended
 * after a blank-line separator rather than clobbering it — quoting is additive.
 * Returns the draft unchanged when the selection is empty.
 */
export const composeQuotedDraft = (draft: string, selection: string): string => {
  const quote = toBlockquote(selection);
  if (!quote) return draft;
  const block = `${quote}\n\n`;
  if (draft.trim().length === 0) return block;
  // Keep the existing draft, ensure a blank-line gap, then the quote block.
  return `${draft.replace(/\s*$/u, '')}\n\n${block}`;
};

/** How a draft is delivered when it must not take the person's attention. */
export interface ReplaceDraftOptions {
  readonly focus?: boolean;
  readonly note?: string;
}

/** The files and places in a message box: the ready files' ids, whether any is still going up or failed, and whether a place stands there. */
export interface BoxFiles {
  readonly ids: readonly string[];
  readonly pending: boolean;
  readonly failed: boolean;
  readonly place: boolean;
}

/** What taking the guard answers: the box as it stood at that moment, or why it could not be taken. */
export type BoxGrab =
  | { readonly ok: true; readonly files: BoxFiles; readonly token?: number }
  | { readonly ok: false; readonly why: string };

/** A mounted composer, addressable by the daemon and ferret it belongs to. */
export interface ComposerQuoteTarget extends DaemonFerretScope {
  /** The draft the composer currently holds. */
  readonly draft: () => string;
  /** Whether it holds more than words (a file, a place): something only a message carries, never the words of an answer. */
  readonly holdsMore?: () => boolean;
  /** Which mounted box this is: a box mounted again for the same item is another one. */
  readonly instance?: object;
  /** What the box holds of files and places RIGHT NOW (read at the press, and again after any wait). */
  readonly files?: () => BoxFiles | undefined;
  /**
   * Takes the box's ONE guard for an answer, at once: from here until {@link free} the whole box stands still (no adding, removing, typing or
   * ordinary Send) and says `line`. Refused with a sentence when the box is itself sending a message, is in the middle of a word, or is held.
   */
  readonly grab?: (line: (files: number) => string) => BoxGrab;
  /** Gives the guard back (every outcome: yes, a refusal, a doubt, a failure). A box that has gone away has nothing to give back. */
  readonly free?: (token?: number) => void;
  /** Whether the daemon's own copy of this box names exactly these files and nothing waits to be sent (see the shared draft's `holds`). */
  readonly confirmIds?: (ids: readonly string[], token?: number) => Promise<boolean>;
  /** Whether this very mounted box, still held, shows exactly these ready files, with nothing uploading or failed and no place. */
  readonly same?: (ids: readonly string[], token?: number) => boolean;
  /** After a yes: clears exactly these files (by id) through the shared draft and waits, bounded, for the daemon to acknowledge it. */
  readonly release?: (ids: readonly string[], token?: number) => Promise<void>;
  /**
   * Replace the draft, then focus and put the caret at the end of it. With `{ focus: false }` the draft changes and NOTHING else
   * does: focus and the caret stay where they were, so a keystroke the person meant for something else never lands here.
   * `note` is a short line the box shows beside the draft until the person edits it (who put those words there).
   */
  readonly replaceDraft: (next: string, options?: ReplaceDraftOptions) => void;
}

const targets = new Map<string, ComposerQuoteTarget>();

/**
 * Publishes a mounted composer as the quote target for its own scope. The
 * returned disposer removes only this registration, so a composer unmounting
 * after its replacement registered cannot orphan the live one.
 */
export const registerComposerQuoteTarget = (target: ComposerQuoteTarget): (() => void) => {
  const key = daemonFerretKey(target);
  targets.set(key, target);
  return () => {
    if (targets.get(key) === target) targets.delete(key);
  };
};

export const composerQuoteTarget = (scope: DaemonFerretScope): ComposerQuoteTarget | null =>
  targets.get(daemonFerretKey(scope)) ?? null;

/** The honest result of asking a composer to take a quoted selection. */
export type QuoteOutcome = 'quoted' | 'empty' | 'no-composer';

/**
 * Quotes a captured selection into one ferret's composer.
 *
 * `empty` covers both a whitespace-only selection and a draft the quote would not
 * change; `no-composer` means no composer is mounted for that scope (the reader
 * is on another tab, a structured question replaced the composer, or the pane is
 * read-only). The default scope is the declared foreground pane — the same source
 * of truth pin capture uses — so a quote never lands in a background daemon's
 * ferret.
 */
export const quoteSelectionIntoComposer = (
  selection: string,
  scope: DaemonFerretScope | null = getForegroundPinScope(),
): QuoteOutcome => {
  if (scope === null) return 'no-composer';
  const target = composerQuoteTarget(scope);
  if (target === null) return 'no-composer';
  const next = composeQuotedDraft(target.draft(), selection);
  if (next === target.draft()) return 'empty';
  target.replaceDraft(next);
  return 'quoted';
};

/**
 * Quiet lines a page asks a box to wear under files it names (e.g. "went with your last answer"), kept BY SCOPE and by the file's stable id, so a
 * box that mounts after the page asked (a lazy composer) still wears them. Nothing is removed by it: the owner decides.
 */
const markLines = new Map<string, ReadonlyMap<string, string>>();
const markListeners = new Set<() => void>();
const NO_MARKS: ReadonlyMap<string, string> = new Map();

export const setComposerMarks = (scope: DaemonFerretScope, ids: readonly string[], line: string): void => {
  const key = daemonFerretKey(scope);
  const before = markLines.get(key) ?? NO_MARKS;
  if (ids.every(id => before.get(id) === line)) return;
  markLines.set(key, new Map([...before, ...ids.map(id => [id, line] as const)]));
  for (const listener of [...markListeners]) listener();
};

export const composerMarksOf = (scope: DaemonFerretScope): ReadonlyMap<string, string> =>
  markLines.get(daemonFerretKey(scope)) ?? NO_MARKS;

export const subscribeComposerMarks = (listener: () => void): (() => void) => {
  markListeners.add(listener);
  return () => void markListeners.delete(listener);
};
