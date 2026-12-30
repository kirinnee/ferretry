/** WHAT ANOTHER FERRET BROUGHT TO AN ITEM: the tabs a join gave it (docs/agenda.md, "Joining items"), each by the whole title of the item it came from. */
import type { AgendaRound } from './agenda-round.ts';
import { itemPageOf } from './item-page.ts';

export interface JoinedTab {
  readonly id: string;
  readonly title: string;
}

const JOINED_ID = /^from-a\d+$/u;
/** A tab is called "^A5 · Its title", and cut there when that is too long: then the first line of its text has the title whole. */
const NUMBER = /^\^A\d+ · /u;
const WHOLE = /^From \^A\d+ «([\s\S]+?)», joined here on /u;

export const joinedTabs = (round: AgendaRound): readonly JoinedTab[] =>
  (itemPageOf(round)?.tabs ?? []).flatMap(tab =>
    tab.kind === 'own' && JOINED_ID.test(tab.id)
      ? [{ id: tab.id, title: WHOLE.exec(tab.body)?.[1] ?? tab.title.replace(NUMBER, '') }]
      : [],
  );
