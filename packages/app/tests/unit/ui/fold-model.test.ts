import { describe, expect, it } from 'bun:test';
import {
  EMPTY_FOLDS,
  everyFoldHidden,
  foldsFromStored,
  foldsToStored,
  hiddenFoldCount,
  isFoldHidden,
  isFoldOpen,
  openAllWords,
  showButtonWords,
  shownFolds,
  withAllFoldsOpen,
  withFoldHidden,
  withFoldOpen,
  withFoldRevealed,
  withNoFoldsHidden,
} from '../../../src/ui/fold-model.ts';

const IDS = ['a', 'b', 'c'] as const;

describe('fold memory', () => {
  it('starts with every section closed and shown', () => {
    expect(isFoldOpen(EMPTY_FOLDS, 'a')).toBe(false);
    expect(isFoldHidden(EMPTY_FOLDS, 'a')).toBe(false);
  });

  it('reads and writes the stored shape, sorted, and an unknown page is empty', () => {
    expect(foldsFromStored(undefined)).toBe(EMPTY_FOLDS);
    expect(foldsFromStored({})).toEqual(EMPTY_FOLDS);
    const memory = foldsFromStored({ open: ['b', 'a'], hidden: ['c'] });
    expect(isFoldOpen(memory, 'a')).toBe(true);
    expect(isFoldHidden(memory, 'c')).toBe(true);
    expect(foldsToStored(memory)).toEqual({ open: ['a', 'b'], hidden: ['c'] });
  });

  it('opens and closes one section, and says nothing changed by returning the same memory', () => {
    const opened = withFoldOpen(EMPTY_FOLDS, 'a', true);
    expect(isFoldOpen(opened, 'a')).toBe(true);
    expect(withFoldOpen(opened, 'a', true)).toBe(opened);
    expect(isFoldOpen(withFoldOpen(opened, 'a', false), 'a')).toBe(false);
    expect(withFoldOpen(EMPTY_FOLDS, 'a', false)).toBe(EMPTY_FOLDS);
  });

  it('hides and shows one section', () => {
    const hidden = withFoldHidden(EMPTY_FOLDS, 'b', true);
    expect(isFoldHidden(hidden, 'b')).toBe(true);
    expect(withFoldHidden(hidden, 'b', true)).toBe(hidden);
    expect(isFoldHidden(withFoldHidden(hidden, 'b', false), 'b')).toBe(false);
  });

  it('reveals a hidden, closed section: shown and open', () => {
    const memory = withFoldHidden(EMPTY_FOLDS, 'a', true);
    const revealed = withFoldRevealed(memory, 'a');
    expect(isFoldHidden(revealed, 'a')).toBe(false);
    expect(isFoldOpen(revealed, 'a')).toBe(true);
    expect(withFoldRevealed(revealed, 'a')).toBe(revealed);
  });

  it('opens and closes every SHOWN section; a hidden one keeps what it had', () => {
    const base = withFoldHidden(withFoldOpen(EMPTY_FOLDS, 'c', true), 'c', true);
    const all = withAllFoldsOpen(base, IDS, true);
    expect([...shownFolds(all, IDS)]).toEqual(['a', 'b']);
    expect(isFoldOpen(all, 'a') && isFoldOpen(all, 'b') && isFoldOpen(all, 'c')).toBe(true);
    const none = withAllFoldsOpen(all, IDS, false);
    expect(isFoldOpen(none, 'a') || isFoldOpen(none, 'b')).toBe(false);
    expect(isFoldOpen(none, 'c')).toBe(true);
    expect(withAllFoldsOpen(none, IDS, false)).toBe(none);
  });

  it('shows every section again and counts the hidden', () => {
    const memory = withFoldHidden(withFoldHidden(EMPTY_FOLDS, 'a', true), 'b', true);
    expect(hiddenFoldCount(memory, IDS)).toBe(2);
    expect(hiddenFoldCount(memory, ['c'])).toBe(0);
    expect(hiddenFoldCount(withNoFoldsHidden(memory, IDS), IDS)).toBe(0);
    expect(withNoFoldsHidden(EMPTY_FOLDS, IDS)).toBe(EMPTY_FOLDS);
  });

  it('words the Show button with how many are hidden', () => {
    expect(showButtonWords(0)).toBe('Show or hide');
    expect(showButtonWords(2)).toBe('Show or hide, 2 hidden');
  });

  it('knows a page whose every section is hidden, and that an empty page is not', () => {
    const memory = IDS.reduce((m, id) => withFoldHidden(m, id, true), EMPTY_FOLDS);
    expect(everyFoldHidden(memory, IDS)).toBe(true);
    expect(everyFoldHidden(withFoldHidden(memory, 'a', false), IDS)).toBe(false);
    expect(everyFoldHidden(EMPTY_FOLDS, [])).toBe(false);
  });

  it('offers "Close all" only while every shown section is open', () => {
    expect(openAllWords(EMPTY_FOLDS, IDS)).toEqual({ words: 'Open all', open: true });
    expect(openAllWords(EMPTY_FOLDS, [])).toEqual({ words: 'Open all', open: true });
    const some = withFoldOpen(EMPTY_FOLDS, 'a', true);
    expect(openAllWords(some, IDS).open).toBe(true);
    const all = withAllFoldsOpen(EMPTY_FOLDS, IDS, true);
    expect(openAllWords(all, IDS)).toEqual({ words: 'Close all', open: false });
    // A hidden section does not count: the two shown ones are open.
    expect(
      openAllWords(withFoldHidden(withFoldOpen(withFoldOpen(EMPTY_FOLDS, 'a', true), 'b', true), 'c', true), IDS).open,
    ).toBe(false);
  });
});
