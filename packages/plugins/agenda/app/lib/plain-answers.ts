/**
 * WHICH ANSWERS MAY STAND ON A MESSAGE BOX: one to three, each given whole by one press, and none of them ALLOWS something. One rule for the
 * item's own page and for the chat, so the two never disagree about what is safe to press away from the item's words.
 */

import { answeredInChat } from '@ferretry/core-asks/contract/v2';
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
  /** A choice that draws itself (`custom`, a group that folds several options) opens in the item, so it is never plain. */
  readonly choices: readonly { readonly key: string; readonly custom?: unknown }[];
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
  !choices.some(choice => choice.custom !== undefined) &&
  !wordy &&
  !choices.some(choice => asksForWords(subject, choice.key));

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
