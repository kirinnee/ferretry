/**
 * THE CARD OF A PRESS, BEFORE THE DAEMON'S OWN: what the page puts in the ferret's chat at the press, under the id the delivery will have
 * (`answer-send-id.ts`), so the owner sees the answer as they see a typed message: at once, "on its way", and the real card takes its place.
 *
 * ONLY WHERE A CARD WILL COME. A card that never comes would stand for ever, so there is none for: an item no ferret raised (the daemon
 * types the answer into nobody), a reply that is not a pick (words, a form, `got-it` — a bare Got it types nothing — and `later`), the other two
 * routes (the page does not know the "who" they make the id from), or a round whose number the page does not know. There the card comes the
 * way it always did, when the daemon says so: late, but one.
 */
import { deliveryText } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound, AgendaRoundReply } from './agenda-round.ts';
import { answerSendId, type Digester } from './answer-send-id.ts';

/** What the page needs of the item it answered. */
export interface AnsweredItem {
  readonly id: string;
  readonly title?: string | undefined;
  /** The ferret that raised it: only its own items are typed into it. */
  readonly from?: string | undefined;
}

export interface EarlyAnswer {
  readonly sendId: string;
  readonly ferretId: string;
  readonly message: string;
}

/** The card for a pick on `item`, or `undefined` for none (see above, and for a page with no SHA-256 or a failed one). */
export const earlyAnswer = async (
  item: AnsweredItem,
  round: { readonly action: AgendaRound['action']; readonly rounds: number },
  reply: AgendaRoundReply,
  subtle?: Digester | null,
): Promise<EarlyAnswer | undefined> => {
  if (item.from === undefined || item.title === undefined || reply.type !== 'choice') return undefined;
  const sendId = await (subtle === undefined
    ? answerSendId(item.id, round.rounds)
    : answerSendId(item.id, round.rounds, subtle));
  if (sendId === undefined) return undefined;
  const label =
    round.action.type === 'choice' ? round.action.options.find(each => each.id === reply.choice)?.label : undefined;
  const message = deliveryText(
    `^${item.id}`,
    item.title,
    { effect: 'choose', choice: reply.choice, ...(reply.text === undefined ? {} : { text: reply.text }) },
    'host',
    undefined,
    undefined,
    label,
  );
  return { sendId, ferretId: item.from, message };
};
