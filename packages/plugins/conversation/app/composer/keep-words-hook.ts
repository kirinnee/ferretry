/**
 * Conversation's side of `conversation.keep-words`: another surface (Projects' "Ask a ferret about this") puts words at the end of
 * a ferret's own unsent words. It is `keepWords` over the document draft store, bound to the machine the shell names and the ferret
 * the caller names, so the words can only reach that scope's box. A blank line separates them from what is already there. Never sends.
 */
import { daemonFerretScope } from '@ferretry/app';
import type { ConversationKeepWords } from '../../contract/app-hooks.ts';
import { documentDraftStore } from './drafts.ts';
import { shownBoxFor } from './instant-send.ts';
import { keepWords } from './keep-words.ts';

/** The action for one daemon. */
export function keepWordsFor(daemon: string, store = documentDraftStore): ConversationKeepWords {
  return Object.freeze({
    keep: (ferret: string, words: string): void => {
      if (ferret.trim() === '' || words.trim() === '') return;
      const scope = daemonFerretScope({ daemonId: daemon }, ferret);
      const now = shownBoxFor(scope)?.read() ?? store.load(scope);
      keepWords(store, scope, now.trim() === '' ? words : `\n\n${words}`);
    },
  });
}
