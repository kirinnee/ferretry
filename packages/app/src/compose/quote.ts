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

/**
 * How sending the files of the box ALONE went (an answer's files go before the answer, as one ordinary message): `none` there were none
 * (or a place stands in the box too), `sent` they are with the ferret and the box let them go, `waiting` the device keeps them for the
 * connection (they stay in the box; the same press again is the same send), `refused` they did not go, or may have gone (typed, not yet
 * shown), and stay in the box.
 */
export type FilesFirst =
  | { readonly kind: 'none' }
  | { readonly kind: 'sent' }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'refused'; readonly words: string; readonly held?: boolean };

/** A mounted composer, addressable by the daemon and ferret it belongs to. */
export interface ComposerQuoteTarget extends DaemonFerretScope {
  /** The draft the composer currently holds. */
  readonly draft: () => string;
  /** Whether it holds more than words (a file, a place): something only a message carries, never the words of an answer. */
  readonly holdsMore?: () => boolean;
  /**
   * Sends the files of the box as ONE message with `message` as its words; the draft is not touched. The batch is frozen when first tried and kept for
   * `item` under one request id until the machine has answered it for good: the same press again resumes THAT batch (never a second
   * message), also after a reopen or with every chip taken out; only the files of that batch leave the box.
   */
  /** The owner's own "Discard" of a held files message for `item`: cancelled under its id, the record gone. */
  readonly discardFiles?: (item: string, force?: boolean) => Promise<'discarded' | 'unknown'>;
  readonly sendFiles?: (message: string, item: string) => Promise<FilesFirst>;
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
