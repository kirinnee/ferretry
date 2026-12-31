/**
 * WORDS THAT ARRIVE AFTER THEIR BOX WENT AWAY. A dictation that was running when its box left (a sign pressed, X, Back, another page)
 * finishes by itself, and its words belong to the scope it was begun in (daemon, ferret, item): they are put at the END of that scope's
 * own unsent words — in the box on screen for it, else in the saved draft, saved at once — never sent, never put in another scope.
 *
 * A box drawn again starts from the saved draft, and the machine's draft then greets it as a first contact whose OLDER words can win
 * (`use-shared-draft.ts`). So the words are also remembered here — whether or not a box is drawn — until the box has had its first answer
 * from the machine, and are then added as an ordinary edit if they are not already at its end. Words the person has changed meanwhile
 * (deleted, or sent) are theirs and are never added again.
 *
 * A box whose page was closed onto its ferret's chat goes on THERE (`goOnIn`): its words, and what is still being said into it, belong to that box from then on,
 * until its own page is opened again.
 */
import { useEffect } from 'react';
import type { DaemonDraftStore } from './drafts.ts';
import { shownBoxFor } from './instant-send.ts';
import { late } from './late-words.ts';
import { type DaemonFerretScope, daemonFerretKey } from './seam.ts';
import { addToLeftCopy } from './use-shared-draft.ts';

/** What the words become when put after `now`: one space between them unless there is a break already. */
const appendedWords = (now: string, words: string, apart = false): string =>
  now.trim() === '' ? words : apart ? `${now.trimEnd()}\n\n${words}` : `${now}${/\s$/.test(now) ? '' : ' '}${words}`;

/** Whether `words` already stand at the END of `text`, as whole words ("yes" does not end "yesterday", "no" is not in "know"). */
const endsWithWords = (text: string, words: string): boolean => {
  const body = text.trimEnd();
  const tail = words.trim();
  return (
    tail !== '' &&
    body.endsWith(tail) &&
    (body.length === tail.length || /\s/.test(body[body.length - tail.length - 1] ?? ''))
  );
};

/** Where the words of a box go on that was closed, by the box. */
const goesOn = new Map<string, DaemonFerretScope>();
export const goOnIn = (scope: DaemonFerretScope, to: DaemonFerretScope): void =>
  void goesOn.set(daemonFerretKey(scope), to);
/** Its page was opened again: its words are its own. */
export const isBack = (scope: DaemonFerretScope): void => void goesOn.delete(daemonFerretKey(scope));

/** Puts `words` at the end of the unsent words of `scope`; returns the new text. */
export const keepWords = (
  store: Pick<DaemonDraftStore, 'load' | 'save'>,
  begunIn: DaemonFerretScope,
  words: string,
  /** The words stand on their own lines, a blank line behind what is there (not one space): a path and its quote. */
  apart = false,
): string => {
  const scope = goesOn.get(daemonFerretKey(begunIn)) ?? begunIn;
  if (words.trim() === '') return store.load(scope);
  const box = shownBoxFor(scope);
  const now = box?.read() ?? store.load(scope);
  const text = appendedWords(now, words, apart);
  store.save(scope, text);
  box?.write(text);
  const key = daemonFerretKey(scope);
  // No box, but this tab still holds the copy the box left: the words become an edit of THAT copy, so the box drawn again takes it up and the
  // typed words and the said words go to the machine together, with no first contact at all.
  // The words stay remembered as well (a send's leaving copy may write over the left one): the box drawn again lets them go when it takes the copy up.
  if (box === undefined) addToLeftCopy(scope, now, text);
  const before = late.get(key);
  late.set(key, {
    words: appendedWords(before?.words ?? '', words, apart),
    apart: before?.apart === true || apart,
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
    if (!endsWithWords(draft, kept.words)) setDraft(appendedWords(draft, kept.words, kept.apart === true));
  }, [contact, draft, key, setDraft]);
};
