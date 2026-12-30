/**
 * WHAT A REPLY ON AN ITEM TELLS ITS FERRET, for both sides of the line: the machine writes it into its outbox, and the device that gave the
 * reply stands the same words in the ferret's chat at the press, before the machine has answered. So the id, the words and WHOM they go to are
 * decided here once, with nothing of node in it (docs/standards/fact-ownership).
 *
 * The id says which ROUND was answered, never which answer: two devices that answer one round differently have the same id. Whoever puts a
 * device's row and the machine's together must also ask whether they say the same ({@link sameReplyWords}).
 */

import type { AgendaFormField } from '../snapshot/agenda.ts';
import { sha256Hex } from '../snapshot/sha256.ts';
import { readOwnerReply } from './agenda-reply.ts';
import { deliveryText } from './delivery-text.ts';
import { withoutNothingPressed } from './hung.ts';
import type { AnswerId, AnswerInput } from './input.ts';
import { doneStepsOf } from './item-page.ts';
import { type AgendaReplyInput, answerOfReply } from './topics.ts';

/** The id of the answer to one round (counted from 0) of an agenda: made of the two alone, never of the request, so a round has one answer. */
export const agendaAnswerId = (agenda: string, round: number): AnswerId =>
  `an_${sha256Hex(`agenda\u0000${agenda}\u0000${round}`).slice(0, 24)}` as AnswerId;

/** The send an answer reaches its ferret as. */
export const answerSendId = (answerId: string): string => `deliver:${answerId}`;

/** The send one more line on an answered item reaches its ferret as: the line's own request, on that item. */
export const moreSendId = (agenda: string, requestId: string): string => `more:${agenda}/${requestId}`;

/** What the ferret reads of one more line. */
export const moreText = (agenda: string, words: string): string => `^${agenda} ${words}`;

/** Who raised an item and for which ferret, as every read of it says. */
interface Raised {
  readonly raisedBy: string;
  readonly from?: string | null | undefined;
  readonly kind: string;
}

/**
 * The ferret that is told of an answer, or `undefined`: nobody is. Only a ferret's own item has a terminal to type into. A bare Got it on a
 * notice says only that the owner read it, so it is typed into nobody: it would start a turn that has nothing to do.
 */
export const toldFerret = (
  { raisedBy, from, kind }: Raised,
  answer: Pick<AnswerInput, 'effect' | 'text' | 'choice'>,
): string | undefined =>
  raisedBy !== 'agent' ||
  from === null ||
  from === undefined ||
  (kind === 'notice' && answer.effect === 'done' && (answer.text ?? answer.choice) === undefined)
    ? undefined
    : from;

/** The round a device answered, AS IT WAS READ there: never a newer one, whatever the machine holds by then. */
export interface RepliedRound extends Raised {
  /** `A5`. */
  readonly id: string;
  readonly title: string;
  readonly rounds: readonly {
    readonly action: {
      readonly type: string;
      readonly options?: readonly { readonly id: string; readonly label: string }[];
      readonly fields?: readonly AgendaFormField[];
    };
  }[];
  /** The default of its Request has run: a yes is then told as "raise it again", in the machine's own words. */
  readonly expired?: boolean;
  /** The steps of its to-do, and the ids of those that are ticked. */
  readonly steps?: readonly { readonly id: string; readonly text: string }[] | undefined;
  readonly ticked?: readonly string[] | undefined;
}

/** One message to a ferret as it stands in the chat: the send's id, whom it goes to and the words. */
export interface ToldReply {
  readonly id: string;
  readonly ferret: string;
  readonly text: string;
}

/** What the owner's reply to a round will tell a ferret; `undefined` where nobody is told, or where only the machine knows the words. */
export function toldOfReply(read: RepliedRound, reply: AgendaReplyInput['reply']): ToldReply | undefined {
  if (reply.type === 'later' || read.rounds.length === 0 || read.expired === true) return undefined;
  const answer = answerOfReply(reply, 1);
  const ferret = toldFerret(read, answer);
  if (ferret === undefined) return undefined;
  const action = read.rounds.at(-1)?.action;
  const formAsked = action?.type === 'form' && (answer.values !== undefined || answer.effect === 'clarify');
  const steps = (read.steps ?? []).map(({ id, text }) => ({ id, text }));
  const done = new Set([...(read.ticked ?? []), ...doneStepsOf(steps, undefined, answer)]);
  return {
    id: answerSendId(agendaAnswerId(read.id, read.rounds.length - 1)),
    ferret,
    text: deliveryText(
      `^${read.id}`,
      read.title,
      answer,
      'host',
      formAsked ? action.fields : undefined,
      steps.length === 0
        ? undefined
        : {
            done: steps.filter(step => done.has(step.id)).map(step => step.text),
            open: steps.filter(step => !done.has(step.id)).map(step => step.text),
          },
      action?.options?.find(option => option.id === answer.choice)?.label,
    ),
  };
}

const said = (text: string): string | undefined => {
  const part = readOwnerReply(withoutNothingPressed(text))?.parts[0];
  return part === undefined
    ? undefined
    : JSON.stringify([
        part.kind,
        part.items.map(item => item.id),
        part.choice ?? part.unlabelled ?? null,
        part.act ?? null,
        part.words,
        part.note ?? null,
      ]);
};

/**
 * Whether two texts of one reply say the same: the same item, pick and words. Not letter for letter, because the machine may write a line of
 * its own below the owner's, and an older one leaves out what a newer app writes. Of a burst the machine's text is the first reply.
 */
export const sameReplyWords = (ours: string, machines: string): boolean => {
  if (ours === machines) return true;
  const mine = said(ours);
  return mine !== undefined && mine === said(machines);
};
