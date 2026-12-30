/**
 * WHAT AN ANSWER OF THIS DEVICE WILL TELL A FERRET, known at the press: the send's id, whom it goes to and the very words, by the function the
 * machine writes them with (`toldOfReply`, `moreText`). The ferret's chat draws it from here before the machine has answered
 * (`features/outbox/device-replies.ts`). Everything is taken from the round AS IT WAS READ, which is the round the reply names by its etag.
 */

import {
  deviceGiver,
  type ItemAct,
  moreSendId,
  moreText,
  toldFerret,
  toldOfAct,
  toldOfReply,
  type ToldReply,
} from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../contract/index.ts';
import type { AgendaRound, AgendaRoundReply } from './agenda-round.ts';
import { itemPageOf } from './item-page.ts';

/** The round a reply names, with as much of it as the screen that sends it has read (a topic's decisions read no rounds). */
export type RoundAsRead = Pick<AgendaRound, 'etag'> & {
  readonly agenda?: { readonly rounds?: AgendaRound['agenda']['rounds'] };
  readonly request?: { readonly expired?: unknown } | undefined;
};

/** The item as the screen holds it. */
type Item = Pick<AskRow, 'id'> & Partial<Pick<AskRow, 'title' | 'type' | 'raisedBy' | 'from'>>;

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
      expired: round.request?.expired !== undefined,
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
  ({ id, title, type, raisedBy, from }: Item, act: ItemAct, deviceId: string | undefined) =>
  (requestId: string): ToldReply | undefined =>
    deviceId === undefined || title === undefined || type === undefined || raisedBy === undefined
      ? undefined
      : toldOfAct({ id, title, kind: type, raisedBy, from }, act, deviceGiver(deviceId), requestId);

/** What one more line on an answered item tells its ferret, under the id of the request it travels as. */
export const toldOfMore =
  ({ id, type, raisedBy, from }: Item, words: string) =>
  (requestId: string): ToldReply | undefined => {
    if (type === undefined || raisedBy === undefined) return undefined;
    const ferret = toldFerret({ raisedBy, from, kind: type }, { effect: 'clarify', text: words });
    return ferret === undefined ? undefined : { id: moreSendId(id, requestId), ferret, text: moreText(id, words) };
  };
