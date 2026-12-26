/** The four places as one tab strip. Requests and Inbox wear different icons (two groups you tell apart by eye). */

import { BellRing, Inbox, Layers, ScrollText } from 'lucide-react';
import type { ReactNode } from 'react';
import { countLabel, PLACE_LABELS, PLACES, type Place } from '../../lib/places.ts';

const ICONS: Readonly<Record<Place, ReactNode>> = {
  requests: <BellRing aria-hidden="true" size={16} />,
  inbox: <Inbox aria-hidden="true" size={16} />,
  topics: <Layers aria-hidden="true" size={16} />,
  log: <ScrollText aria-hidden="true" size={16} />,
};

export function PlacesNav({
  place,
  counts,
  cut,
  onPlace,
  topicsOff = false,
  places = PLACES,
}: {
  /** The places to offer, in order. With only Agenda and Requests the Inbox tab reads "Agenda" (the page is the Inbox). */
  readonly places?: readonly Place[];
  readonly place: Place;
  /** The number on a place's tab, from the list the page already holds: a place with none shows no badge. */
  readonly counts: Readonly<Partial<Record<Place, number>>>;
  /** The read behind the counts did not reach its end: each count is a floor and says so (`3+`, `99+`). */
  readonly cut: boolean;
  readonly onPlace: (place: Place) => void;
  /** Topics are switched off on this machine: there is no such place. */
  readonly topicsOff?: boolean;
}) {
  return (
    <nav aria-label="Places" className="fy-places__nav" data-places-nav="">
      {places
        .filter(each => each !== 'topics' || !topicsOff)
        .map(each => {
          const count = counts[each] ?? 0;
          return (
            <button
              aria-pressed={each === place}
              className="kt-tab fy-places__tab"
              data-place={each}
              key={each}
              onClick={() => onPlace(each)}
              type="button"
            >
              <span className="fy-places__glyph">
                {ICONS[each]}
                {count > 0 ? (
                  <span className="kt-badge fy-places__count" data-place-count="">
                    {countLabel(count, cut)}
                  </span>
                ) : null}
              </span>
              <span>{each === 'inbox' && places.length === 2 ? 'Agenda' : PLACE_LABELS[each]}</span>
            </button>
          );
        })}
    </nav>
  );
}
