/**
 * THE INBOX'S ONE LINE (the owner, 2026-12-25: "make sure all the options take only 1 line"): the filters, which slide sideways when they
 * must, then the search icon, "…" and the X of the sheet it stands in. The page draws no title of its own and the sheet no bar over it.
 */

import { Menu, Search, X, Zap } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { countLabel, INBOX_FILTER_LABELS, INBOX_FILTERS, type InboxFilter } from '../../lib/places.ts';
import { Button, useCloseOverlay, useOwnOverlayHead, useSheetMenu } from '../../shell.ts';

export function InboxHead({
  filter,
  onFilter,
  counts,
  cut,
  searching,
  onSearch,
  answerQuickly,
}: {
  readonly filter: InboxFilter;
  readonly onFilter: (filter: InboxFilter) => void;
  readonly counts: Readonly<Record<Exclude<InboxFilter, 'done'>, number>>;
  /** The open read was cut (more pages wait behind it): the counts on the filters are floors. */
  readonly cut: boolean;
  readonly searching: boolean;
  readonly onSearch: () => void;
  /** "Answer quickly" (v4's name): a button in sight, only while something waits to be answered; it goes across ferrets. */
  readonly answerQuickly?: { readonly rows: number; readonly count: number; readonly onPress: () => void } | undefined;
}) {
  useOwnOverlayHead();
  const close = useCloseOverlay();
  // A phone's sheet covers the page's title bar and its Menu button: the line draws one, left of the filters.
  const openMenu = useSheetMenu();
  /** Whether filters wait beyond an edge of the line: only then that edge fades. */
  const strip = useRef<HTMLFieldSetElement>(null);
  const [more, setMore] = useState<'none' | 'start' | 'end' | 'both'>('none');
  const measure = useCallback((): void => {
    const line = strip.current;
    if (line === null) return;
    const start = line.scrollLeft > 1;
    const end = line.scrollLeft + line.clientWidth < line.scrollWidth - 1;
    setMore(start && end ? 'both' : start ? 'start' : end ? 'end' : 'none');
  }, []);
  // Every drawing: a count that arrives makes the line longer without changing the size of its box.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    if (strip.current === null || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(strip.current);
    return () => watch.disconnect();
  }, [measure]);
  return (
    <header className="fy-inbox-head">
      <h1 className="fy-asks__title sr-only">Inbox</h1>
      {openMenu === undefined ? null : (
        <Button
          aria-haspopup="dialog"
          aria-label="Menu"
          className="fy-inbox-head__tool"
          data-overlay-menu=""
          onClick={openMenu}
          type="button"
          variant="quiet"
        >
          <Menu aria-hidden="true" size={20} />
        </Button>
      )}
      <fieldset className="fy-places__filters fy-inbox-head__filters" data-more={more} onScroll={measure} ref={strip}>
        <legend className="fy-places__legend">Inbox filters</legend>
        {INBOX_FILTERS.map(each => (
          <button
            aria-pressed={each === filter}
            className="kt-tab"
            data-inbox-filter={each}
            key={each}
            onClick={event => {
              // A filter that stood half behind the fade slides into sight when it is chosen.
              event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
              onFilter(each);
            }}
            type="button"
          >
            {INBOX_FILTER_LABELS[each]}
            {each !== 'done' && counts[each] > 0 ? (
              <span className="fy-inbox-head__n"> {countLabel(counts[each], cut)}</span>
            ) : null}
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
      {answerQuickly === undefined || answerQuickly.rows === 0 ? null : (
        <Button
          className="fy-inbox-head__quick"
          data-answer-quickly="head"
          onClick={answerQuickly.onPress}
          type="button"
          variant="primary"
        >
          <Zap aria-hidden="true" size={18} />
          Answer quickly
          {answerQuickly.count > 0 ? <span className="fy-inbox-head__n">{answerQuickly.count}</span> : null}
        </Button>
      )}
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

/** "Answer quickly" on a phone: the first line of the list, 44 px, as wide as it; it scrolls away with the list (the head keeps the words for a wide screen). */
export function AnswerQuicklyLine({
  rows,
  count,
  onPress,
}: {
  readonly rows: number;
  /** The rows the deck really opens, under every tab (version 4 said "Answer quickly 3"). */
  readonly count: number;
  readonly onPress: () => void;
}) {
  if (rows === 0) return null;
  return (
    <Button
      className="fy-inbox-quick-line"
      data-answer-quickly="line"
      onClick={onPress}
      type="button"
      variant="primary"
    >
      <Zap aria-hidden="true" size={18} />
      Answer quickly
      {count > 0 ? <span className="fy-inbox-head__n">{count}</span> : null}
    </Button>
  );
}
