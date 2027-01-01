/**
 * WHAT A REPLY ON AN ITEM TELLS ITS FERRET, for both sides of the line: the machine writes it into its outbox, and the device that gave the
 * reply stands the same words in the ferret's chat at the press, before the machine has answered. So the id, the words and WHOM they go to are
 * decided here once, with nothing of node in it (docs/standards/fact-ownership).
 *
 * The id says which ROUND was answered, never which answer: two devices that answer one round differently have the same id. Whoever puts a
 * device's row and the machine's together must also ask whether they say the same ({@link sameReplyWords}).
 */

import type { AgendaResponse } from '../snapshot/agenda.ts';
import { sha256Hex } from '../snapshot/sha256.ts';
import { readOwnerReply } from './agenda-reply.ts';
import { deliveryText } from './delivery-text.ts';
import { withoutNothingPressed } from './hung.ts';
import type { AnswerId } from './answers.ts';
import type { AnswerInput } from './input.ts';
import { doneStepsOf } from './item-page.ts';
import { type AgendaOfRound, itemOfRound, type ReplyItem } from './reply-item.ts';
import { type AgendaReplyInput, answerOfReply } from './topics.ts';

/** The id of the answer to one round (counted from 0) of an agenda: made of the two alone, never of the request, so a round has one answer. */
export const agendaAnswerId = (agenda: string, round: number): AnswerId =>
  `an_${sha256Hex(`agenda\u0000${agenda}\u0000${round}`).slice(0, 24)}` as AnswerId;

/** The id of an answer that names no round (an item of the older kinds, a "not needed"): made of who gives it and their request. */
export const requestAnswerId = (by: string, requestId: string): AnswerId =>
  `an_${sha256Hex(`${by}\u0000${requestId}`).slice(0, 24)}` as AnswerId;

/**
 * The request each item is closed by when a person closes many at once: all of a ferret they stop, or all of the agent ferrets. Nobody judged the one
 * question, and the act that is kept says so by its id (`requestAnswerId`).
 */
export const closedWithOthers = {
  stopped: (id: string): string => `agenda.stopped:${id}`,
  cleared: (id: string): string => `agenda.clear:${id}`,
};

/** A paired device as the giver of an answer (`by`). */
export const deviceGiver = (deviceId: string): string => `device:${deviceId}`;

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
  readonly rounds: AgendaOfRound['rounds'];
  /** Its words as they were read: what the item asked stands under the owner's own ({@link itemOfRound}). */
  readonly premise?: string | undefined;
  readonly whereWeAre?: string | undefined;
  readonly context?: string | undefined;
  readonly page?: Parameters<typeof itemOfRound>[3];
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
  /** The id is made of who gives it: a device that was paired anew before it went out has another name there, and so the send another id. */
  readonly byGiver?: true;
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
      action?.type === 'choice' ? action.options.find(option => option.id === answer.choice)?.label : undefined,
      itemOfRound(
        read.id,
        read.title,
        {
          premise: read.premise ?? '',
          whereWeAre: read.whereWeAre ?? '',
          context: read.context,
          rounds: read.rounds,
        },
        read.page,
      ),
    ),
  };
}

/** The answer a request's words carry, as the store's answer for that kind of ask. */
export function answerOfResponse(
  response: AgendaResponse | undefined,
  note: string | undefined,
  askVersion: number | undefined,
): AnswerInput {
  const version = askVersion === undefined ? {} : { version: askVersion };
  const words = note === undefined || note.trim() === '' ? {} : { text: note.trim() };
  if (response === undefined) return { effect: 'done', ...words, ...version };
  switch (response.kind) {
    case 'permission':
      return { effect: response.decision, ...words, ...version };
    case 'multiple-choice':
      return { effect: 'choose', choice: response.choice, ...words, ...version };
    case 'answer-review':
      return response.verdict === 'good'
        ? { effect: 'good', ...words, ...version }
        : { effect: 'clarify', text: response.clarification, ...version };
    case 'form':
      return {
        effect: 'done',
        values: Object.fromEntries(
          response.answers.map(entry => [
            entry.id,
            Array.isArray(entry.picked) ? entry.picked.join(', ') : entry.picked,
          ]),
        ),
        ...words,
        ...version,
      };
    default:
      return { effect: 'clarify', text: response.answer, ...version };
  }
}

/** An act on an item that names no round, as a device sends it. */
export interface ItemAct {
  readonly action: string;
  readonly response?: AgendaResponse;
  readonly note?: string;
}

/** What an answer or a "not needed" on an item will tell a ferret, given by `by` under `requestId`; the other acts tell nobody. */
export function toldOfAct(
  item: Raised & {
    readonly id: string;
    readonly title: string;
    /** What it asked, where the screen has read it: without it the words are told without the question. */
    readonly asks?: ReplyItem | undefined;
  },
  { action, response, note }: ItemAct,
  by: string,
  requestId: string,
): ToldReply | undefined {
  if (action !== 'dismiss' && action !== 'resolve') return undefined;
  // A closing keeps its reason in the item's own history: the ferret hears that no answer is needed, never the words.
  const answer: AnswerInput =
    action === 'dismiss' ? { effect: 'dismiss' } : answerOfResponse(response, note, undefined);
  const ferret = toldFerret(item, answer);
  return ferret === undefined
    ? undefined
    : {
        id: answerSendId(requestAnswerId(by, requestId)),
        ferret,
        text: deliveryText(`^${item.id}`, item.title, answer, by, undefined, undefined, undefined, item.asks),
        byGiver: true,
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
