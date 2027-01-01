/**
 * THE ONE INBOX: the Requests as the first group (their own list, `requests-feed.ts`), then the agenda items under their filters, each from ONE
 * read. Topics and Log are no places here: a topic belongs to its ferret, and what is over stands in Done.
 */

import { type ReactNode, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList } from '../../hooks/use-ask-list.ts';
import { useTopicFacts, useTopicSeen } from '../../hooks/use-places.ts';
import { useTopicsOff } from '../../hooks/use-topics-off.ts';
import { usePageWidth } from '../../hooks/use-page-width.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { boardOf } from '../../lib/ask-answer.ts';
import { inboxCounts, inboxRows, type InboxFilter, OPEN_QUERY, TOPICS_QUERY } from '../../lib/places.ts';
import { openRequest, topicAddress, useRequestCardAsks, useRouter } from '../../shell.ts';
import { elsewhereOf, mayBeMore } from '../deck/deck-end.ts';
import { Deck } from '../deck/deck.tsx';
import { AnswerQuicklyLine, InboxHead } from './inbox-head.tsx';
import { InboxPlace } from './inbox-place.tsx';
import { PlaceSearch, type SearchOpen } from './place-search.tsx';
import { useRequestsFeed } from './requests-feed.ts';
import { RequestsPlace } from './requests-place.tsx';
import { WaitingAnswers } from './waiting-answers.tsx';

export interface PlacesPageProps {
  readonly runtime: AgendaRuntime;
  /** The Access banner slot ("Notifications are off for this machine"). */
  readonly banner?: ReactNode;
  /** Opens an ask's (or a topic's) page. */
  readonly onOpen: (row: { readonly id: string }, ferret: string) => void;
  /** Opens a task's page, when Board is installed. */
  readonly onOpenCard: (id: string) => void;
}

const NO_ROWS: readonly AskRow[] = [];

export function PlacesPage({ runtime, banner, onOpen, onOpenCard }: PlacesPageProps) {
  const daemon = runtime.connection.daemonId;
  const { navigate } = useRouter();
  const width = usePageWidth();
  const topicsOff = useTopicsOff(daemon);
  // An old link to a place that is not there is the Inbox, like any place the address does not know.
  // The Topics and the Log are not places of the Inbox (topics belong to their ferret, the Log's words stand in Done): old links lead to the Inbox.
  const open = useAskList(runtime, OPEN_QUERY);
  // The topics only add chips and counts: they are read once the first screen has its rows (or at once when they ARE the screen).
  const firstScreenDrawn = open.list.next !== undefined && !open.list.held;
  const topics = useAskList(runtime, TOPICS_QUERY, {
    names: false,
    enabled: !topicsOff && firstScreenDrawn,
  });
  // What was read before they were switched off is not shown any more.
  const topicList = topicsOff ? NO_ROWS : topics.list.rows;
  const { snapshot: facts, drop } = useTopicFacts(
    runtime.client,
    topicList,
    open.list.rows,
    topicsOff || topics.list.failed || (topics.list.next !== undefined && !topics.list.held),
    topicsOff,
  );
  const seen = useTopicSeen(daemon);
  const [filter, setFilter] = useState<InboxFilter>('needs');
  /** The rows "Answer quickly" in the head's menu would sort (the Inbox says them), and whether the search box is open. */
  const [sortable, setSortable] = useState<readonly AskRow[] | undefined>();
  const [searchOpen, setSearchOpen] = useState(false);
  /** The card deck, when one is open: the rows it sorts, taken once, and the place it covers. */
  const [deck, setDeck] = useState<{
    readonly rows: readonly AskRow[];
    readonly place: 'Inbox';
    /** The Inbox filter it was opened under: its live rows are always the rows of this place and this filter. */
    readonly filter: Exclude<InboxFilter, 'done'>;
  } | null>(null);
  /** What the list still tells after the deck was left (an answer that may not have arrived). */
  const [deckNote, setDeckNote] = useState<string | null>(null);
  /** The moves the owner picked that the computer is still making: the end of the deck never says "empty" over one. */
  const { moving } = runtime.answers;
  const moves = useSyncExternalStore(moving.subscribe, moving.snapshot, moving.snapshot).filter(
    each => !each.done && each.daemonId === runtime.connection.daemonId,
  ).length;
  const openDeck = (rows: readonly AskRow[]): void => {
    setDeckNote(null);
    setDeck({ rows, place: 'Inbox', filter: filter === 'updates' ? 'updates' : 'needs' });
  };
  const topicRows = new Map<string, AskRow>(topicList.map(row => [row.id, row]));
  // The page's one read of the open asks: past its walk (more pages behind it) the counts are floors, and say so.
  const requests = useRequestsFeed(runtime);
  const cut = typeof open.list.next === 'string' || typeof requests.list.next === 'string';

  /** The Requests with a card on top (a password, an approval on the phone): the press opens that card. Any other opens its own page. */
  const cards = useRequestCardAsks(daemon);

  const openAsk = (row: AskRow): void => onOpen(row, boardOf(row));
  const openRequestRow = (row: AskRow): void =>
    row.type === 'input' || cards.has(row.id) ? openRequest({ daemon, ask: row.id }) : openAsk(row);
  // A topic stands beside its ferret's chat, never on a page by itself: Back leads to this place again.
  const openTopic = (row: AskRow): void => {
    seen.markOpened(row.id, row.at);
    navigate(topicAddress({ daemon, ferret: row.from, topic: row.id }));
  };
  const openHit = (hit: SearchOpen): void => {
    const topic = hit.kind === 'ask' ? topicRows.get(hit.ask) : undefined;
    if (topic !== undefined) openTopic(topic);
    else if (hit.kind === 'ask') onOpen({ id: hit.ask }, hit.ferret);
    else onOpenCard(hit.id);
  };
  const searchable = (body: ReactNode): ReactNode => (
    <PlaceSearch
      client={runtime.client}
      onOpen={openHit}
      topics={topicList.map(row => ({ id: row.id, title: row.title }))}
      shown={searchOpen}
      topicsOff={topicsOff}
    >
      {body}
    </PlaceSearch>
  );

  const counts = inboxCounts(open.list.rows, requests.rows, requests.parked);
  return (
    // While sorting it fills the screen: the item in it scrolls by itself, its head and its message box stay in sight.
    <main
      className={deck === null ? 'fy-asks fy-places' : 'fy-asks fy-places fy-page-fill'}
      data-asks-page=""
      data-current-place="inbox"
      {...width}
    >
      {/* While sorting, the deck takes the whole place: no line of options; its X brings it back. */}
      {deck !== null ? null : (
        <InboxHead
          counts={counts}
          cut={cut}
          filter={filter}
          answerQuickly={{
            rows: sortable?.length ?? 0,
            count: sortable?.length ?? 0,
            onPress: () => openDeck(sortable ?? []),
          }}
          onFilter={setFilter}
          onSearch={() => setSearchOpen(open => !open)}
          searching={searchOpen}
        />
      )}
      {deck !== null ? null : (
        <AnswerQuicklyLine
          count={sortable?.length ?? 0}
          onPress={() => openDeck(sortable ?? [])}
          rows={sortable?.length ?? 0}
        />
      )}
      {banner}
      {deck !== null ? null : <WaitingAnswers runtime={runtime} />}
      {deckNote === null || deck !== null ? null : (
        <p className="fy-asks__status" data-deck-note="" role="status">
          {deckNote}
        </p>
      )}
      {deck !== null ? (
        <Deck
          onClose={note => {
            setDeck(null);
            setDeckNote(note ?? null);
          }}
          later={[...inboxRows(open.list.rows, 'later'), ...requests.parked]}
          onLater={() => {
            setDeck(null);
            setDeckNote(null);
            setFilter('later');
          }}
          elsewhere={{
            ...elsewhereOf(open.list.rows, requests.rows, deck.filter, mayBeMore(open.list, requests.list)),
            moves,
            unsent: open.list.held || open.list.failed,
          }}
          place={deck.place}
          rows={inboxRows(open.list.rows, deck.filter)}
          runtime={runtime}
          start={deck.rows}
        />
      ) : null}
      {deck === null ? (
        <RequestsPlace
          feed={requests}
          filter={filter}
          names={open.names}
          onPage={openAsk}
          onRequest={openRequestRow}
          runtime={runtime}
        />
      ) : null}
      {deck === null && filter === 'needs' && requests.rows.length > 0 ? (
        <h2 className="fy-places__heading">Agenda</h2>
      ) : null}
      {deck === null
        ? searchable(
            <InboxPlace
              filter={filter}
              onLater={() => setFilter('later')}
              onSortable={setSortable}
              onOpen={openAsk}
              onOpenTopic={openTopic}
              onStale={drop}
              open={open}
              requests={requests}
              runtime={runtime}
              topicRows={topicRows}
              topics={facts}
            />,
          )
        : null}
    </main>
  );
}
