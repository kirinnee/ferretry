/**
 * THE INBOX'S ONE LINE (the owner, 2026-12-25: "make sure all the options take only 1 line"): the filters, which slide sideways when they
 * must, then the search icon, "…" and the X of the sheet it stands in. The page draws no title of its own and the sheet no bar over it.
 */

import { Search, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { countLabel, INBOX_FILTER_LABELS, INBOX_FILTERS, type InboxFilter } from '../../lib/places.ts';
import { Button, useCloseOverlay, useOwnOverlayHead } from '../../shell.ts';

export function InboxHead({
  filter,
  onFilter,
  counts,
  cut,
  searching,
  onSearch,
  menu,
}: {
  readonly filter: InboxFilter;
  readonly onFilter: (filter: InboxFilter) => void;
  readonly counts: Readonly<Record<Exclude<InboxFilter, 'done'>, number>>;
  /** The open read was cut (more pages wait behind it): the counts on the filters are floors. */
  readonly cut: boolean;
  readonly searching: boolean;
  readonly onSearch: () => void;
  /** "…": the rare things. */
  readonly menu: ReactNode;
}) {
  useOwnOverlayHead();
  const close = useCloseOverlay();
  return (
    <header className="fy-inbox-head">
      <h1 className="fy-asks__title sr-only">Inbox</h1>
      <fieldset className="fy-places__filters fy-inbox-head__filters">
        <legend className="fy-places__legend">Inbox filters</legend>
        {INBOX_FILTERS.map(each => (
          <button
            aria-pressed={each === filter}
            className="kt-tab"
            data-inbox-filter={each}
            key={each}
            onClick={() => onFilter(each)}
            type="button"
          >
            {INBOX_FILTER_LABELS[each]}
            {each !== 'done' && counts[each] > 0 ? ` ${countLabel(counts[each], cut)}` : ''}
          </button>
        ))}
      </fieldset>
      <button
        aria-label="Search the inbox"
        aria-pressed={searching}
        className="fy-inbox-head__tool"
        data-search-toggle=""
        onClick={onSearch}
        type="button"
      >
        <Search aria-hidden="true" size={20} />
      </button>
      {menu}
      {close === undefined ? null : (
        <Button
          aria-label="Close"
          className="fy-inbox-head__tool"
          data-overlay-close=""
          onClick={close}
          type="button"
          variant="quiet"
        >
          <X aria-hidden="true" size={20} />
        </Button>
      )}
    </header>
  );
}
