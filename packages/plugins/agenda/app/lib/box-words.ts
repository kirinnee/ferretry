/**
 * THE MESSAGE BOX IS THE ONLY SEND (the owner, 2026-12-29: "pressing any options should include the composer text"): what stands in a ferret's
 * message box goes with the answer that is pressed. How it is read, why it may have to wait, and how it leaves the box is one thing for
 * every screen that draws answers: the item's own page and the answers over the ferret's chat.
 */

import { flushSync } from 'react-dom';
import type { composerQuoteTarget } from '../shell.ts';
import type { AgendaRoundReply } from './agenda-round.ts';
import { FORM_ANSWER_LIMIT } from './ask-answer.ts';

type Box = ReturnType<typeof composerQuoteTarget>;

const extrasOf = (box: Box, files: boolean) => (box?.holdsMore?.() === true && files ? box.extras?.() : undefined);

/** Why what stands in the box cannot go with an answer now, in one sentence; nothing when it can. */
export const boxHolds = (box: Box): string | undefined => {
  const more = extrasOf(box, true);
  return more !== undefined && 'wait' in more ? more.wait : undefined;
};

/** What stands in the box as the words of an answer: what is typed, then each file by its token. `files`: the asker can open what is attached. */
export const boxWords = (box: Box, files: boolean): string => {
  const more = extrasOf(box, files);
  return [box?.draft().trim() ?? '', more !== undefined && 'words' in more ? more.words : '']
    .filter(part => part !== '')
    .join('\n\n');
};

/** The words went with the answer: they leave the box, unless something else was typed meanwhile. */
export const emptyBoxOf = (box: Box, files: boolean, said: string): void => {
  if (box === null || said === '' || boxWords(box, files) !== said) return;
  // The card or the page is gone at once: the cleared box is drawn first, so its saved draft is cleared too and never comes back.
  flushSync(() => {
    box.replaceDraft('', { focus: false });
    if (box.holdsMore?.() === true) box.clearExtras?.();
  });
};

/** Why these words cannot go: by how much they are too long for an answer, or for `most` letters. Nothing is ever cut. */
export const tooLong = (said: string, most: number = FORM_ANSWER_LIMIT): string | undefined =>
  said.length > most
    ? `That is ${String(said.length - most)} characters too long for an answer. Make it shorter.`
    : undefined;

/** A reply with the words of the message box in it. Words alone stay words: never a pick, never an answered form. */
export const withWords = (reply: AgendaRoundReply, text: string): AgendaRoundReply =>
  reply.type === 'form' && Object.keys(reply.values).length === 0 && text !== ''
    ? { type: 'words', text }
    : text === '' || reply.type === 'words' || reply.type === 'later' || (reply.type === 'choice' && 'text' in reply)
      ? reply
      : { ...reply, text };
