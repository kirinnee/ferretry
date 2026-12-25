/**
 * "WHAT SHOULD CHANGE?": the Board's plan and spec question offers Approve, Change and Not now. Change is the only one of them that needs
 * the owner's words (the lead is told them whole), so on that one question Change opens a box instead of answering at once. Which
 * question is decided here and nowhere else: raised by the Board, and the option is `change`. Every other raiser's `change` is an
 * ordinary one-press option; another raiser with the same need is a decision for later, not for this rule.
 */

import { REQUEST_ENDED } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound } from './agenda-round.ts';

/** The plugin whose question this is. */
const BOARD_RAISER = 'board';
/** The option of that question that asks for words. */
const CHANGE_OPTION = 'change';

/** The longest words an answer carries (the daemon's own limit on `text`). */
export const MAX_CHANGE_WORDS = 2048;

/** The label of the box. */
export const CHANGE_LABEL = 'What should change?';
/** What is said above Send while the box is empty. */
export const WITHOUT_WORDS = 'Without words, the ferret will ask you what to change.';

/** Whether pressing this option of this ask asks for words first. One pure answer for the page, the rows and the topic's decisions. */
export const asksForWords = (ask: { readonly raiser?: string | undefined }, option: string): boolean =>
  ask.raiser === BOARD_RAISER && option === CHANGE_OPTION;

/** The device's key for the words typed in the box of one item on one machine. */
export const changeWordsKey = (daemon: string, id: string): string => `${daemon}/${id}/change-words`;

/** The device's key for whether the box was left open or closed (beside the words). */
export const changeOpenKey = (daemon: string, id: string): string => `${daemon}/${id}/change-open`;

/** Said above Send when words wait in the page's message box: they do not travel with Change. */
export const MESSAGE_WORDS_STAY = 'Your words in the message box are not sent with this.';

/** How many characters over the limit these words are (after the trim that is sent); 0 when they fit. */
export const overBy = (words: string): number => Math.max(0, words.trim().length - MAX_CHANGE_WORDS);

/** The sentence for words that are too long: by how much, and that nothing was sent or cut. */
export const tooLong = (words: string): string => {
  const over = overBy(words);
  return `These words are ${over.toLocaleString('en-US')} character${over === 1 ? '' : 's'} too long (the limit is ${MAX_CHANGE_WORDS.toLocaleString('en-US')}). Nothing was cut and nothing was sent: shorten them.`;
};

/** The word of the option that was answered in the round's last reply, from the option's own label; empty when it names none. */
const answeredLabel = (round: Pick<AgendaRound, 'agenda'>): string => {
  const last = round.agenda.rounds.at(-1) as
    | {
        readonly action?: { readonly type?: string; readonly options?: readonly { id: string; label: string }[] };
        readonly reply?: { readonly answer?: { readonly choice?: string } };
      }
    | undefined;
  const choice = last?.reply?.answer?.choice;
  if (choice === undefined) return '';
  return last?.action?.options?.find(option => option.id === choice)?.label ?? '';
};

/**
 * The page's words when the round was answered before this press: the option's LABEL, never an id; without a label, just "Already answered.".
 * It says "on another device" only when this page has no send of its own whose arrival is unknown (a broken line can hide a send that arrived).
 */
export const alreadyAnswered = (round: Pick<AgendaRound, 'agenda'>, thisDevice = false): string => {
  const label = answeredLabel(round);
  if (label === '') return 'Already answered.';
  return thisDevice ? `Already answered: ${label}.` : `Already answered on another device: ${label}.`;
};

/**
 * The words for a refusal with code `closed`, from the round read again: answered, a Request that ran out of time, closed without an answer
 * (withdrawn, replaced), or not read. A ferret's item whose time ran out went to the Inbox (`place`) and was closed by something else.
 */
export const closedSentence = (
  round:
    | (Pick<AgendaRound, 'agenda'> & Partial<Pick<AgendaRound, 'request'>> & { readonly state?: string })
    | undefined,
  thisDevice: boolean,
): string => {
  // No round read (a bad line again): nothing is known about whose answer closed it, so nothing is said about the owner's.
  if (round === undefined) return 'This question is already closed.';
  if (round.state === 'answered') return alreadyAnswered(round, thisDevice);
  return round.request?.expired !== undefined && round.request.place === 'request'
    ? REQUEST_ENDED
    : 'This question was closed before your answer arrived.';
};

/** The question asked when a pick is pressed while the box under Change still holds words. */
export const CHANGE_HELD = 'Your words under “What should change?” are not sent with this.';
