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
    return page(query.state === 'answered,dismissed' ? (lists.closed ?? []) : (lists.open ?? []));
  };
  return world;
};

/** Every request that reached the daemon on one route. */
export const calledOn = (world: AskWorld, route: string) => world.daemon.asked.filter(each => each.route === route);
