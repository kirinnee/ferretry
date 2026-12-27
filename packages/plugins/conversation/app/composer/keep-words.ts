/**
 * WORDS THAT ARRIVE AFTER THEIR BOX WENT AWAY. A dictation that was running when its box left (a sign pressed, X, Back, another page)
 * finishes by itself, and its words belong to the scope it was begun in (daemon, ferret, item): they are put at the END of that scope's
 * own unsent words — in the box on screen for it, else in the saved draft, saved at once — never sent, never put in another scope.
 *
 * A box drawn again starts from the saved draft, and the machine's draft then greets it as a first contact whose OLDER words can win
 * (`use-shared-draft.ts`). So the words are also remembered here — whether or not a box is drawn — until the box has had its first answer
 * from the machine, and are then added as an ordinary edit if they are not already at its end. Words the person has changed meanwhile
 * (deleted, or sent) are theirs and are never added again.
 */
import { useEffect } from 'react';
import type { DaemonDraftStore } from './drafts.ts';
import { shownBoxFor } from './instant-send.ts';
import { type DaemonFerretScope, daemonFerretKey } from './seam.ts';

/** What the words become when put after `now`: one space between them unless there is a break already. */
export const appendedWords = (now: string, words: string): string =>
  now.trim() === '' ? words : `${now}${/\s$/.test(now) ? '' : ' '}${words}`;

/** Whether `words` already stand at the END of `text`, as whole words ("yes" does not end "yesterday", "no" is not in "know"). */
export const endsWithWords = (text: string, words: string): boolean => {
  const body = text.trimEnd();
  const tail = words.trim();
  return (
    tail !== '' &&
    body.endsWith(tail) &&
    (body.length === tail.length || /\s/.test(body[body.length - tail.length - 1] ?? ''))
  );
};

/** The words kept for a scope until its box is greeted, and the text of the box when they were put there (what is not the person's yet). */
interface Late {
  words: string;
  /** What stood in the scope's unsent words before the first of the kept words was put behind it. */
  before: string;
  /** The text the box showed with the words in it, once known: a different text before the machine's answer is the person's edit. */
  shown: string | undefined;
}
const late = new Map<string, Late>();

/** What stood in the scope's unsent words before the words kept for it, while its box has not had its first answer yet (undefined: none kept). */
export const textBeforeLateWords = (key: string): string | undefined => late.get(key)?.before;

/** Puts `words` at the end of the unsent words of `scope`; returns the new text. */
export const keepWords = (
  store: Pick<DaemonDraftStore, 'load' | 'save'>,
  scope: DaemonFerretScope,
  words: string,
): string => {
  if (words.trim() === '') return store.load(scope);
  const box = shownBoxFor(scope);
  const now = box?.read() ?? store.load(scope);
  const text = appendedWords(now, words);
  store.save(scope, text);
  box?.write(text);
  const key = daemonFerretKey(scope);
  const before = late.get(key);
  late.set(key, {
    words: appendedWords(before?.words ?? '', words),
    before: before?.before ?? now,
    shown: box === undefined ? undefined : text,
  });
  return text;
};

/**
 * The box of `scope` shows `draft`; `contact` says the machine has answered with its draft. Before that, a change of the text is the person's
 * (the kept words are theirs then); after it, kept words that are not at the end of the box are added to it as an ordinary edit.
 */
export const useLateWords = (
  scope: DaemonFerretScope,
  draft: string,
  setDraft: (text: string) => void,
  contact: boolean,
): void => {
  const key = daemonFerretKey(scope);
  useEffect(() => {
    const kept = late.get(key);
    if (kept === undefined) return;
    if (!contact) {
      if (kept.shown === undefined) kept.shown = draft;
      else if (kept.shown !== draft) late.delete(key);
      return;
    }
    late.delete(key);
    if (!endsWithWords(draft, kept.words)) setDraft(appendedWords(draft, kept.words));
  }, [contact, draft, key, setDraft]);
};
