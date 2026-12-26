/**
 * THE AGENDA PAGE, AS FOUR PLACES (docs/agenda.md "The four places"): Requests, Inbox, Topics and Log, one at a time under one
 * tab strip. Requests and Inbox share ONE read of the open asks (so the counts on the tabs are that read's, never a second
 * counter); Topics and Log read their own lists when they are shown. The place is in the address (`?place=`), so a link and the
 * Back button land where the owner was.
 */

import { type ReactNode, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList } from '../../hooks/use-ask-list.ts';
import { useTopicFacts, useTopicSeen } from '../../hooks/use-places.ts';
import { useTopicsOff } from '../../hooks/use-topics-off.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { boardOf } from '../../lib/ask-answer.ts';
import {
  inboxCounts,
  inboxRows,
  type InboxFilter,
  OPEN_QUERY,
  opensRequestModal,
  type Place,
  requestsOf,
  TOPICS_QUERY,
} from '../../lib/places.ts';
import { openRequest, usePluginOff } from '../../shell.ts';
import { Deck } from '../deck/deck.tsx';
import { ClearAgentsControl } from '../agenda/clear-agents.tsx';
import { InboxPlace } from './inbox-place.tsx';
import { LogPlace } from './log-place.tsx';
import { PlaceSearch, type SearchOpen } from './place-search.tsx';
import { PlacesNav } from './places-nav.tsx';
import { RequestsPlace } from './requests-place.tsx';
import { TopicsPlace } from './topics-place.tsx';
import { WaitingAnswers } from './waiting-answers.tsx';

export interface PlacesPageProps {
  readonly runtime: AgendaRuntime;
  readonly place: Place;
  readonly onPlace: (place: Place) => void;
  /** The Access banner slot ("Notifications are off for this machine"). */
  readonly banner?: ReactNode;
  /** Opens an ask's (or a topic's) page. */
  readonly onOpen: (row: { readonly id: string }, ferret: string) => void;
  /** Opens a task's page, when Board is installed. */
  readonly onOpenCard: (id: string) => void;
  /** How Requests stand apart from the agenda items: two tabs (Agenda, Requests), or the first group of the one list. */
  readonly requestsLayout?: 'tabs' | 'group';
}

const NO_ROWS: readonly AskRow[] = [];

export function PlacesPage({
  runtime,
  place: asked,
  onPlace,
  banner,
  onOpen,
  onOpenCard,
  requestsLayout = 'tabs',
}: PlacesPageProps) {
  const daemon = runtime.connection.daemonId;
  const topicsOff = useTopicsOff(daemon);
  const tasksOff = usePluginOff(daemon, 'board');
  // An old link to a place that is not there is the Inbox, like any place the address does not know.
  // The Topics and the Log are not places of the Inbox (topics belong to their ferret, the Log's words stand in Done): old links lead to the Inbox.
  const gone = asked === 'topics' || asked === 'log' || (requestsLayout === 'group' && asked === 'requests');
  const place = gone ? 'inbox' : asked;
  const open = useAskList(runtime, OPEN_QUERY);
  // The topics only add chips and counts: they are read once the first screen has its rows (or at once when they ARE the screen).
  const firstScreenDrawn = open.list.next !== undefined && !open.list.held;
  const topics = useAskList(runtime, TOPICS_QUERY, {
    names: false,
    enabled: !topicsOff && (place === 'topics' || firstScreenDrawn),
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
  /** The card deck, when one is open: the rows it sorts, taken once, and the place it covers. */
  const [deck, setDeck] = useState<{
    readonly rows: readonly AskRow[];
    readonly place: 'Inbox' | 'Requests';
    /** The Inbox filter it was opened under: its live rows are always the rows of this place and this filter. */
    readonly filter: Exclude<InboxFilter, 'done'>;
  } | null>(null);
  /** What the list still tells after the deck was left (an answer that may not have arrived). */
  const [deckNote, setDeckNote] = useState<string | null>(null);
  const openDeck = (rows: readonly AskRow[], from: 'Inbox' | 'Requests'): void => {
    setDeckNote(null);
    setDeck({ rows, place: from, filter: filter === 'updates' ? 'updates' : 'needs' });
  };
  const topicRows = new Map<string, AskRow>(topicList.map(row => [row.id, row]));
  const target = { daemonId: daemon, name: runtime.name, connection: runtime.connection };
  // The counts are the page's one read of the open asks: past its walk (more pages behind it) they are floors, and say so.
  const cut = typeof open.list.next === 'string';
  const counts = { requests: requestsOf(open.list.rows).length, inbox: inboxCounts(open.list.rows).needs };

  const openAsk = (row: AskRow): void => onOpen(row, boardOf(row));
  const openTopic = (row: AskRow): void => {
    seen.markOpened(row.id, row.at);
    openAsk(row);
  };
  const openRequestRow = (row: AskRow): void =>
    opensRequestModal(row) ? openRequest({ daemon, ask: row.id }) : openAsk(row);
  const openHit = (hit: SearchOpen): void =>
    hit.kind === 'ask' ? onOpen({ id: hit.ask }, hit.ferret) : onOpenCard(hit.id);
  const searchable = (body: ReactNode): ReactNode => (
    <PlaceSearch
      client={runtime.client}
      onOpen={openHit}
      tasksOff={tasksOff}
      topics={topicList.map(row => ({ id: row.id, title: row.title }))}
      topicsOff={topicsOff}
    >
      {body}
    </PlaceSearch>
  );

  return (
    <main className="fy-asks fy-places" data-asks-page="" data-current-place={place}>
      {/* While sorting, the deck takes the whole place: no heading, no tabs; its X brings them back. */}
      {deck !== null ? null : (
        <header className="fy-asks__head">
          <h1 className="fy-asks__title">Inbox</h1>
          <ClearAgentsControl port={runtime.clearPort} targets={[target]} />
        </header>
      )}
      {banner}
      {deck !== null || requestsLayout === 'group' ? null : (
        <PlacesNav
          counts={counts}
          cut={cut}
          onPlace={onPlace}
          place={place}
          places={['inbox', 'requests']}
          topicsOff={topicsOff}
        />
      )}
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
          place={deck.place}
          rows={deck.place === 'Requests' ? requestsOf(open.list.rows) : inboxRows(open.list.rows, deck.filter)}
          runtime={runtime}
          start={deck.rows}
        />
      ) : null}
      {deck !== null ? null : place === 'requests' ? (
        <RequestsPlace onRequest={openRequestRow} onSort={rows => openDeck(rows, 'Requests')} open={open} />
      ) : null}
      {deck === null && place === 'inbox' && requestsLayout === 'group' && filter === 'needs' ? (
        <RequestsPlace grouped onRequest={openRequestRow} onSort={rows => openDeck(rows, 'Requests')} open={open} />
      ) : null}
      {deck === null && place === 'inbox'
        ? searchable(
            <InboxPlace
              filter={filter}
              onFilter={setFilter}
              cut={cut}
              onOpen={openAsk}
              onOpenTopic={openTopic}
              onSort={rows => openDeck(rows, 'Inbox')}
              onStale={drop}
              open={open}
              runtime={runtime}
              topicRows={topicRows}
              topics={facts}
            />,
          )
        : null}
      {deck === null && place === 'topics'
        ? searchable(<TopicsPlace facts={facts} onOpen={openAsk} seen={seen} topics={topics} />)
        : null}
      {deck === null && place === 'log'
        ? searchable(
            <LogPlace
              onOpen={(ask, ferret) => onOpen({ id: ask }, ferret)}
              onOpenCard={onOpenCard}
              runtime={runtime}
              topicsOff={topicsOff}
            />,
          )
        : null}
    </main>
  );
}
