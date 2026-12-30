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

/** What a part of the program asks takes no file and no place (only a ferret can open one), so they are never left behind unsaid. */
const HOLDS_MORE =
  'This question takes no file and no place. Take it out of the message box, or send it as a message first.';

const extrasOf = (box: Box, files: boolean) => (box?.holdsMore?.() === true && files ? box.extras?.() : undefined);

/** Why what stands in the box cannot go with an answer now, in one sentence; nothing when it can. `files`: the asker can open what is attached. */
export const boxHolds = (box: Box, files: boolean): string | undefined => {
  if (box?.holdsMore?.() !== true) return undefined;
  const more = extrasOf(box, files);
  return more === undefined ? HOLDS_MORE : 'wait' in more ? more.wait : undefined;
};

/** What stands in the box as the words of an answer: what is typed, then each file by its token. */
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

/** Words longer than an answer holds: with the arrow, and nothing else, they go as a message about the item. */
export const isTooLong = (said: string): boolean => said.length > FORM_ANSWER_LIMIT;

/** Why these words cannot be an answer: by how much they are too long. Nothing is ever cut. `alone`: the arrow sends them by themselves, as a message. */
export const tooLong = (said: string, alone = false): string | undefined =>
  isTooLong(said)
    ? `That is ${String(said.length - FORM_ANSWER_LIMIT)} characters too long for an answer. Make it shorter${alone ? ', or send it alone first, with the arrow' : ''}.`
    : undefined;

/** A reply with the words of the message box in it. Words alone stay words: never a pick, never an answered form. */
export const withWords = (reply: AgendaRoundReply, text: string): AgendaRoundReply =>
  reply.type === 'form' && Object.keys(reply.values).length === 0 && text !== ''
    ? { type: 'words', text }
    : text === '' || reply.type === 'words' || reply.type === 'later' || (reply.type === 'choice' && 'text' in reply)
      ? reply
      : { ...reply, text };
