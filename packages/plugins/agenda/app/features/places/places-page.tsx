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
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { boardOf } from '../../lib/ask-answer.ts';
import {
  inboxCounts,
  type InboxFilter,
  OPEN_QUERY,
  opensRequestModal,
  type Place,
  requestsOf,
  TOPICS_QUERY,
} from '../../lib/places.ts';
import { openRequest } from '../../shell.ts';
import { Deck } from '../deck/deck.tsx';
import { ClearAgentsControl } from '../agenda/clear-agents.tsx';
import { InboxPlace } from './inbox-place.tsx';
import { LogPlace } from './log-place.tsx';
import { PlaceSearch, type SearchOpen } from './place-search.tsx';
import { PlacesNav } from './places-nav.tsx';
import { RequestsPlace } from './requests-place.tsx';
import { TopicsPlace } from './topics-place.tsx';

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
}

export function PlacesPage({ runtime, place, onPlace, banner, onOpen, onOpenCard }: PlacesPageProps) {
  const daemon = runtime.connection.daemonId;
  const open = useAskList(runtime, OPEN_QUERY);
  // The topics only add chips and counts: they are read once the first screen has its rows (or at once when they ARE the screen).
  const firstScreenDrawn = open.list.next !== undefined && !open.list.held;
  const topics = useAskList(runtime, TOPICS_QUERY, { names: false, enabled: place === 'topics' || firstScreenDrawn });
  const { snapshot: facts, drop } = useTopicFacts(runtime.client, topics.list.rows, open.list.rows);
  const seen = useTopicSeen(daemon);
  const [filter, setFilter] = useState<InboxFilter>('needs');
  /** The card deck, when one is open: the rows it sorts, taken once, and the place it covers. */
  const [deck, setDeck] = useState<{ readonly rows: readonly AskRow[]; readonly place: 'Inbox' | 'Requests' } | null>(
    null,
  );
  const topicRows = new Map<string, AskRow>(topics.list.rows.map(row => [row.id, row]));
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
      topics={topics.list.rows.map(row => ({ id: row.id, title: row.title }))}
    >
      {body}
    </PlaceSearch>
  );

  return (
    <main className="fy-asks fy-places" data-asks-page="" data-current-place={place}>
      <header className="fy-asks__head">
        <h1 className="fy-asks__title">Agenda</h1>
        <ClearAgentsControl port={runtime.clearPort} targets={[target]} />
      </header>
      {banner}
      <PlacesNav
        counts={counts}
        cut={cut}
        onPlace={next => {
          setDeck(null);
          onPlace(next);
        }}
        place={place}
      />
      {deck !== null ? (
        <Deck
          onClose={() => setDeck(null)}
          place={deck.place}
          rows={open.list.rows}
          runtime={runtime}
          start={deck.rows}
        />
      ) : null}
      {deck !== null ? null : place === 'requests' ? (
        <RequestsPlace onRequest={openRequestRow} onSort={rows => setDeck({ rows, place: 'Requests' })} open={open} />
      ) : null}
      {deck === null && place === 'inbox'
        ? searchable(
            <InboxPlace
              filter={filter}
              onFilter={setFilter}
              cut={cut}
              onOpen={openAsk}
              onOpenTopic={openTopic}
              onSort={rows => setDeck({ rows, place: 'Inbox' })}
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
            />,
          )
        : null}
    </main>
  );
}
