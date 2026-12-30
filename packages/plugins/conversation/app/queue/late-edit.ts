/**
 * AN EDIT THAT COMES TOO LATE. The ferret has the message already, or the queue no longer has it: the first words stand, and the
 * new ones would be gone with the editor. They go back into the message box instead, by the road a refused message takes
 * (`giveWordsBack`: in front of what stands there, never over it, and saved on this device at once), and the person reads it.
 */
import { type DaemonDraftStore, documentDraftStore } from '../composer/drafts.ts';
import { giveWordsBack } from '../composer/instant-send.ts';
import { daemonConnection, daemonFerretScope } from '../composer/seam.ts';
import { QueueActionError } from './send-queue.ts';

const WORDS_BACK_COPY = 'Your new words are in the message box.';

/** What the row says when the message left while its editor stood open. */
export const LEFT_WHILE_EDITED_COPY = `It has left the queue, so it can no longer be changed. ${WORDS_BACK_COPY}`;

/** The same, when an earlier Save got no answer and the computer still does not say which words the ferret has. */
export const UNSURE_WHILE_EDITED_COPY = `The ferret took this message, and the computer does not say whether it has your change. ${WORDS_BACK_COPY} Send them only if the message above has the old ones.`;

/** While that is asked, for at most {@link ASK_AGAIN_LIMIT_MS}: the words stand in it, so they are never out of sight. */
export const askingAboutEdit = (words: string): string =>
  `The ferret took this message. Looking whether it has your change: ${words}`;
export const ASK_AGAIN_LIMIT_MS = 8_000;

/** The edit can never be made: typed, or gone. Any other failure changed nothing, and the editor keeps the words. */
export const isTooLate = (error: unknown): error is QueueActionError =>
  error instanceof QueueActionError && error.kind !== 'other';

/** Runs one save; too late, it hands `giveBack` the turn and says where the new words are. `giveBack` answers whether it had any. */
export const savingLate = async <Result>(save: () => Promise<Result>, giveBack: () => boolean): Promise<Result> => {
  try {
    return await save();
  } catch (error) {
    if (!isTooLate(error) || !giveBack()) throw error;
    throw new QueueActionError(`${error.message} ${WORDS_BACK_COPY}`, error.kind);
  }
};

/** The Queue pages' way: into the message box of the ferret the row is for, on screen or not. */
export const wordsToBox = (
  row: { readonly daemonId: string; readonly ferretId: string },
  words: string | undefined,
  store: Pick<DaemonDraftStore, 'load' | 'save' | 'clear'> = documentDraftStore,
): boolean => {
  if (words === undefined || words === '') return false;
  giveWordsBack(store, daemonFerretScope(daemonConnection(row.daemonId), row.ferretId), words);
  return true;
};
