/**
 * WHICH ANSWERS MAY STAND ON A MESSAGE BOX: one to three, each given whole by one press, and none of them ALLOWS something. One rule for the
 * item's own page and for the chat, so the two never disagree about what is safe to press away from the item's words.
 */

import { isRightQuestion } from '@ferretry/core-asks/contract/v2';
import type { AskFull, AskRow } from '../../contract/index.ts';
import { type AgendaRound, roundMatch } from './agenda-round.ts';
import { asksForWords } from './change-words.ts';
import { groupAsks } from './group-asks.ts';
import { itemPageOf } from './item-page.ts';

/** How many answers still stand side by side over the box. */
const MOST_IN_DOCK = 3;

/** What the owner ALLOWS with a press: a permission, a Request's yes, a yes with a word to type. */
export const allowsSomething = (type: AskFull['type'] | undefined, round: AgendaRound | undefined): boolean =>
  type === 'permission' ||
  (round?.request !== undefined && (round.request.match !== undefined || round.request.yes.length > 0));

/** An item that is answered in its own parts (a to-do's ticks, the sections of a long form), never by a row of buttons. */
export const answeredInParts = (round: AgendaRound | undefined): boolean => {
  const type = round === undefined ? undefined : itemPageOf(round)?.type;
  return type === 'todo' || type === 'long-form';
};

/** Whether every one of these answers is plain, and there are few enough of them. */
export const plainAnswers = ({
  subject,
  type,
  round,
  choices,
  wordy,
}: {
  readonly subject: { readonly raiser?: string | undefined };
  readonly type: AskFull['type'] | undefined;
  /** The round, for an agenda item. */
  readonly round: AgendaRound | undefined;
  readonly choices: readonly { readonly key: string }[];
  /** One of the answers is the owner's words. */
  readonly wordy: boolean;
}): boolean =>
  !allowsSomething(type, round) &&
  !answeredInParts(round) &&
  (round === undefined || roundMatch(round) === undefined) &&
  round?.action.type !== 'later' &&
  round?.action.type !== 'form' &&
  choices.length > 0 &&
  choices.length <= MOST_IN_DOCK &&
  !wordy &&
  !choices.some(choice => asksForWords(subject, choice.key));

/**
 * Whether an item may be answered in its ferret's chat WITHOUT being opened: only what the ferret asks for itself. What a part of the program asks
 * (a merge, a GitHub command, a held setting, a Request) and what gives a right (Asks' own list) is read in its item first.
 */
export const answeredInChat = (ask: Pick<AskFull, 'raisedBy' | 'raiser' | 'raiseKey' | 'request'>): boolean =>
  ask.raisedBy === 'agent' && ask.request === undefined && !isRightQuestion(ask);

/**
 * Whether an item's own tabs may DRAW a diagram, a chart or an inline picture: only an item a ferret raised for itself, with no Request on its
 * round and no right it gives. In an item of the program ("Approve the spec") the tab's words are what the person says yes to, so a code block
 * stays the code it is. `request` is the round's, which is what the item asks now.
 */
export const ownTabsDraw = (
  ask: Pick<AskFull, 'raisedBy' | 'raiser' | 'raiseKey' | 'request'>,
  request: unknown,
): boolean => request === undefined && answeredInChat(ask);

/** The ONE item of these that needs the owner; nothing when none does, or two: a chat then shows no answers, so nobody answers the wrong one. */
export const onlyWaiting = (rows: readonly AskRow[]): AskRow | undefined => {
  const waiting = groupAsks(rows).find(group => group.id === 'needs-you')?.rows ?? [];
  return waiting.length === 1 ? waiting[0] : undefined;
};

/** Money, something deleted, or something everybody sees. */
const HEAVY: readonly RegExp[] = [
  /[$€£¥]\s?\d|\d\s?[$€£¥]|\b(?:usd|eur|dollars?|euros?|cents?|costs?|charges?|charged|paid|pays?|payments?|buy|buys|purchases?|bills?|billed|billing|spends?|fees?)\b/iu,
  /\b(?:deletes?|deleted|deleting|deletion|removes?|removed|removing|erases?|erased|wipes?|wiped|destroys?|destroyed|drops?|dropped|lost|irreversibl[ey]|cannot be undone|can’t be undone|can't be undone)\b/iu,
  /\b(?:public|publicly|publish(?:es|ed|ing)?|everybody|everyone|releases?|released|releasing|goes live|go live)\b/iu,
];

/**
 * Whether what is written about an answer says that it costs money, deletes something or goes public: the chat shows only the
 * label, so such a question is answered in its item, where that is read. IT READS WORDS, so it can only take answers off a chat, never put one there,
 * and a consequence in other words is missed; what gives a right is never left to it (`answeredInChat`).
 */
export const saysHeavy = (details: readonly (string | undefined)[]): boolean =>
  details.some(detail => detail !== undefined && HEAVY.some(words => words.test(detail)));
