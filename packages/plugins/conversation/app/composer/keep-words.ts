/**
 * WORDS THAT ARRIVE AFTER THEIR BOX WENT AWAY. A dictation that was running when its box left (a sign pressed, X, Back, another page)
 * finishes by itself, and its words belong to the box it was begun in: they are put at the END of that scope's own unsent words, in
 * the box on screen for the scope if there is one, else in the saved draft, saved at once. They are never sent and never put in another scope.
 */
import type { DaemonDraftStore } from './drafts.ts';
import { type DaemonFerretScope } from './seam.ts';

/** What the words become when put after `now`: one space between them unless there is a break already. */
export const appendedWords = (now: string, words: string): string =>
  now.trim() === '' ? words : `${now}${/\s$/.test(now) ? '' : ' '}${words}`;

/** Puts `words` at the end of the unsent words of `scope`; returns the new text. */
export const keepWords = (store: Pick<DaemonDraftStore, 'load' | 'save'>, scope: DaemonFerretScope, words: string): string => {
  const text = appendedWords(store.load(scope), words);
  store.save(scope, text);
  return text;
};
