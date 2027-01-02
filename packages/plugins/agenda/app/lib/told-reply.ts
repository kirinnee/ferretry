/**
 * WHAT AN ANSWER OF THIS DEVICE WILL TELL A FERRET, known at the press: the send's id, whom it goes to and the very words, by the function the
 * machine writes them with (`toldOfReply`, `moreText`). The ferret's chat draws it from here before the machine has answered
 * (`features/outbox/device-replies.ts`). Everything is taken from the round AS IT WAS READ, which is the round the reply names by its etag.
 */

import {
  aboutItemText,
  deviceGiver,
  itemOfAsk,
  itemOfRound,
  type ItemAct,
  moreSendId,
  moreText,
  type ReplyItem,
  toldFerret,
  toldOfAct,
  toldOfReply,
  type ToldReply,
} from '@ferretry/core-asks/contract/v2';
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { AgendaRound, AgendaRoundReply } from './agenda-round.ts';
import { itemPageOf } from './item-page.ts';

/** The round a reply names, with as much of it as the screen that sends it has read (a topic's decisions read no rounds). */
export type RoundAsRead = Pick<AgendaRound, 'etag'> & {
  readonly agenda?: Partial<Pick<AgendaRound['agenda'], 'premise' | 'whereWeAre' | 'context' | 'rounds'>>;
  readonly request?: { readonly match?: { readonly yes: string; readonly text: string } | undefined } | undefined;
};

type Page = Parameters<typeof itemOfRound>[3];
/** The page of the item as the machine sent it: both sides make the question from the same. */
const pageOf = (round: object): Page => (round as { readonly page?: Page }).page;

/** The item as the screen holds it. */
type Item = Pick<AskRow, 'id'> &
  Partial<Pick<AskRow, 'title' | 'type' | 'raisedBy' | 'from'>> &
  Partial<Pick<AskFull, 'why' | 'options'>>;

/** What the item asked, where this screen has read it: an agenda's from its round, any other's from the whole item (a list row has no question). */
export const asksOf = ({ id, title = '', type, why, options }: Item, round: AgendaRound | undefined) =>
  type === 'agenda'
    ? round === undefined
      ? undefined
      : itemOfRound(id, title, round.agenda, pageOf(round))
    : why === undefined || type === undefined || type === 'form'
      ? undefined
      : itemOfAsk({ id, title, kind: type, why, options });

/** What a reply to a round tells a ferret; `undefined`: nobody hears of it, or this screen has not read enough to say it. */
export const toldOfAnswer = (item: Item, round: RoundAsRead, reply: AgendaRoundReply): ToldReply | undefined => {
  const { id, title, type, raisedBy, from } = item;
  const rounds = round.agenda?.rounds;
  if (title === undefined || type === undefined || raisedBy === undefined || rounds === undefined) return undefined;
  const page = itemPageOf(round);
  return toldOfReply(
    {
      id,
      title,
      kind: type,
      raisedBy,
      from,
      rounds,
      premise: round.agenda?.premise,
      whereWeAre: round.agenda?.whereWeAre,
      context: round.agenda?.context,
      page: pageOf(round),
      expired: (round.request as { readonly expired?: unknown } | undefined)?.expired !== undefined,
      steps: page?.steps,
      ticked: [...(page?.done ?? [])],
    },
    reply as Parameters<typeof toldOfReply>[1],
  );
};

/**
 * What an act that names no round (an item of the older kinds, "not needed") tells its ferret. Its id is made of who gives it, so a device that does
 * not know yet what the machine calls it says nothing early.
 */
export const toldOfItemAct =
  (item: Item, act: ItemAct, deviceId: string | undefined, round?: AgendaRound) =>
  (requestId: string): ToldReply | undefined => {
    const { id, title, type, raisedBy, from } = item;
    if (deviceId === undefined || title === undefined || type === undefined || raisedBy === undefined) return undefined;
    const asks = asksOf(item, round);
    return toldOfAct({ id, title, kind: type, raisedBy, from, asks }, act, deviceGiver(deviceId), requestId);
  };

/** What words on an open item tell its ferret that press none of its buttons: the item as it was read goes with them. */
export const toldOfWords =
  (ferret: string, asks: ReplyItem, words: string) =>
  (requestId: string): ToldReply => ({
    id: moreSendId(asks.id, requestId),
    ferret,
    text: aboutItemText(asks, words, { needsPress: true }),
  });

/** What one more line on an answered item tells its ferret, under the id of the request it travels as. */
export const toldOfMore =
  ({ id, type, raisedBy, from }: Item, words: string) =>
  (requestId: string): ToldReply | undefined => {
    if (type === undefined || raisedBy === undefined) return undefined;
    const ferret = toldFerret({ raisedBy, from, kind: type }, { effect: 'clarify', text: words });
    return ferret === undefined ? undefined : { id: moreSendId(id, requestId), ferret, text: moreText(id, words) };
  };
