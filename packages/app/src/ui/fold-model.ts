/**
 * WHAT A PAGE OF FOLDING SECTIONS REMEMBERS, as plain values: which sections the person opened and which they hid.
 *
 * Pure and total — nothing here reads a screen or a store. A section is closed and shown until somebody opens or hides it,
 * so the memory holds only the exceptions, and a section no page has ever mentioned is simply "closed, shown".
 */

export interface FoldMemory {
  /** Sections left open. Everything else is closed. */
  readonly open: ReadonlySet<string>;
  /** Sections taken off the page. Everything else is shown. */
  readonly hidden: ReadonlySet<string>;
}

/** What a page that nobody has touched remembers: every section closed, none hidden. */
export const EMPTY_FOLDS: FoldMemory = { open: new Set(), hidden: new Set() };

/** The stored shape: two lists of section ids. */
export interface StoredFolds {
  readonly open?: readonly string[] | undefined;
  readonly hidden?: readonly string[] | undefined;
}

export const foldsFromStored = (stored: StoredFolds | undefined): FoldMemory =>
  stored === undefined ? EMPTY_FOLDS : { open: new Set(stored.open ?? []), hidden: new Set(stored.hidden ?? []) };

/** Sorted, so the same memory is the same text. */
export const foldsToStored = (memory: FoldMemory): { readonly open: string[]; readonly hidden: string[] } => ({
  open: [...memory.open].sort(),
  hidden: [...memory.hidden].sort(),
});

export const isFoldOpen = (memory: FoldMemory, id: string): boolean => memory.open.has(id);
export const isFoldHidden = (memory: FoldMemory, id: string): boolean => memory.hidden.has(id);

const toggled = (set: ReadonlySet<string>, ids: readonly string[], on: boolean): ReadonlySet<string> => {
  const next = new Set(set);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
};

/** One section opened or closed. The same memory comes back when nothing changes. */
export const withFoldOpen = (memory: FoldMemory, id: string, open: boolean): FoldMemory =>
  memory.open.has(id) === open ? memory : { ...memory, open: toggled(memory.open, [id], open) };

/** One section hidden or shown again. The same memory comes back when nothing changes. */
export const withFoldHidden = (memory: FoldMemory, id: string, hidden: boolean): FoldMemory =>
  memory.hidden.has(id) === hidden ? memory : { ...memory, hidden: toggled(memory.hidden, [id], hidden) };

/** Something jumped into a section: it is shown and open, whatever it was. */
export const withFoldRevealed = (memory: FoldMemory, id: string): FoldMemory =>
  withFoldOpen(withFoldHidden(memory, id, false), id, true);

/** The sections of `ids` that are on the page. */
export const shownFolds = (memory: FoldMemory, ids: readonly string[]): readonly string[] =>
  ids.filter(id => !memory.hidden.has(id));

/** Every section of `ids` that is on the page opened (or closed): a hidden one keeps what it had. */
export const withAllFoldsOpen = (memory: FoldMemory, ids: readonly string[], open: boolean): FoldMemory => {
  const shown = shownFolds(memory, ids);
  return shown.every(id => memory.open.has(id) === open)
    ? memory
    : { ...memory, open: toggled(memory.open, shown, open) };
};

/** Every section of `ids` back on the page. */
export const withNoFoldsHidden = (memory: FoldMemory, ids: readonly string[]): FoldMemory =>
  ids.every(id => !memory.hidden.has(id)) ? memory : { ...memory, hidden: toggled(memory.hidden, ids, false) };

/** How many of `ids` are off the page. */
export const hiddenFoldCount = (memory: FoldMemory, ids: readonly string[]): number =>
  ids.filter(id => memory.hidden.has(id)).length;

/** The words on the page's "Show or hide" button: it says how many are hidden. */
export const showButtonWords = (hidden: number): string =>
  hidden > 0 ? `Show or hide, ${String(hidden)} hidden` : 'Show or hide';

/** Is every section of `ids` hidden? A page with no sections is not "all hidden": there is nothing to show. */
export const everyFoldHidden = (memory: FoldMemory, ids: readonly string[]): boolean =>
  ids.length > 0 && ids.every(id => memory.hidden.has(id));

/** The one control that opens or closes every shown section: it offers "Close all" only while all of them are open. */
export const openAllWords = (
  memory: FoldMemory,
  ids: readonly string[],
): { readonly words: string; readonly open: boolean } => {
  const shown = shownFolds(memory, ids);
  const allOpen = shown.length > 0 && shown.every(id => memory.open.has(id));
  return allOpen ? { words: 'Close all', open: false } : { words: 'Open all', open: true };
};
