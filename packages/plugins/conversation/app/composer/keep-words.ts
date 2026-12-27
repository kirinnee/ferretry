/**
 * WORDS THAT ARRIVE AFTER THEIR BOX WENT AWAY. A dictation that was running when its box left (a sign pressed, X, Back, another page)
 * finishes by itself, and its words belong to the scope it was begun in (daemon, ferret, item): they are put at the END of that scope's
 * own unsent words — in the box on screen for it, else in the saved draft, saved at once — never sent, never put in another scope.
 *
 * A box drawn again starts from the saved draft, and the machine's draft then greets it as a first contact whose OLDER words can win
 * (`use-shared-draft.ts`). So the words are also remembered here until the box's stream is live, and then added as an ordinary edit.
 */
import { useEffect } from 'react';
import type { DaemonDraftStore } from './drafts.ts';
import { shownBoxFor } from './instant-send.ts';
import { type DaemonFerretScope, daemonFerretKey } from './seam.ts';

/** What the words become when put after `now`: one space between them unless there is a break already. */
export const appendedWords = (now: string, words: string): string =>
  now.trim() === '' ? words : `${now}${/\s$/.test(now) ? '' : ' '}${words}`;

/** The words kept while no box was drawn, by scope, until a box has made first contact with the machine's draft. */
const late = new Map<string, string>();

/** Puts `words` at the end of the unsent words of `scope`; returns the new text. */
export const keepWords = (
  store: Pick<DaemonDraftStore, 'load' | 'save'>,
  scope: DaemonFerretScope,
  words: string,
): string => {
  if (words.trim() === '') return store.load(scope);
  const box = shownBoxFor(scope);
  const text = appendedWords(box?.read() ?? store.load(scope), words);
  store.save(scope, text);
  if (box !== undefined) box.write(text);
  else late.set(daemonFerretKey(scope), appendedWords(late.get(daemonFerretKey(scope)) ?? '', words));
  return text;
};

/** The box of `scope` says it is live: kept words the machine's draft did not carry are added to it as an ordinary edit. */
export const useLateWords = (
  scope: DaemonFerretScope,
  draft: string,
  setDraft: (text: string) => void,
  live: boolean,
): void => {
  const key = daemonFerretKey(scope);
  useEffect(() => {
    const words = late.get(key);
    if (!live || words === undefined) return;
    late.delete(key);
    if (!draft.includes(words)) setDraft(appendedWords(draft, words));
  }, [draft, key, live, setDraft]);
};
