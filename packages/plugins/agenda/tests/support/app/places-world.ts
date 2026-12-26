/** A daemon for the four places: the open, topic, closed and archived lists by query, a topic's agendas, the audit log and the search. */

import type { AskRow } from '../../../contract/index.ts';
import { type AskWorld, askWorld, page } from './ask-world.ts';

export interface PlacesLists {
  open?: readonly AskRow[];
  topics?: readonly AskRow[];
  closed?: readonly AskRow[];
  archived?: readonly AskRow[];
}

/** The list a query names, by its `type` and `state`. */
export const placesWorld = (lists: PlacesLists = {}): AskWorld => {
  const world = askWorld();
  world.daemon.pagesFor = query => {
    if (query.type === 'topic') return page(query.state === 'archived' ? (lists.archived ?? []) : (lists.topics ?? []));
    if (query.state === 'answered,dismissed') return page(lists.closed ?? []);
    const open = lists.open ?? [];
    // The machine's own mark says what a Request is; the items are its other rows.
    if (query.requests === 'only') return page(open.filter(row => row.request !== undefined));
    return page(query.requests === 'none' ? open.filter(row => row.request === undefined) : open);
  };
  return world;
};

/** Every request that reached the daemon on one route. */
export const calledOn = (world: AskWorld, route: string) => world.daemon.asked.filter(each => each.route === route);
