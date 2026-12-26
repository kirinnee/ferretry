/**
 * THE NEXT ITEM, READ BEFORE IT IS NEEDED: while the owner reads one item the one after it is read too, so a press shows it whole in the
 * same frame. The page that opens on it draws this and reads it again at once, and answers under the version it shows, so an old copy is
 * never answered unseen. One item per client: the next one takes its place.
 */

import type { AskFull } from '../../contract/index.ts';
import type { AgendaCall } from './agenda-call.ts';
import { type AgendaRound, readAgendaRound } from './agenda-round.ts';
import { readAsk, readAskTabs } from './ask-find.ts';
import type { AskTabText } from './ask-view.ts';

interface Ahead {
  readonly id: string;
  ask?: AskFull;
  round?: AgendaRound;
  /** The ferret's notes, read after the item so they never are of a version before it. */
  tabs?: readonly AskTabText[];
}

const AHEAD = new WeakMap<object, Ahead>();

/** Reads one item with its notes and, for an agenda object, its round. A read that fails leaves nothing: the page reads it for itself. */
export const readAhead = async (client: AgendaCall, id: string, agenda: boolean): Promise<void> => {
  const ahead: Ahead = { id };
  AHEAD.set(client, ahead);
  await Promise.all([
    readAsk(client, id).then(async ask => {
      ahead.ask = ask;
      ahead.tabs = await readAskTabs(client, id);
    }),
    agenda
      ? readAgendaRound(client, id).then(round => {
          if (round !== undefined) ahead.round = round;
        })
      : undefined,
  ]).catch(() => undefined);
};

/** What was read ahead of this very item, if anything. */
export const aheadOf = (client: object, id: string): Readonly<Partial<Ahead>> => {
  const ahead = AHEAD.get(client);
  return ahead?.id === id ? ahead : {};
};
