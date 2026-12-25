/**
 * THE SEARCH BOX of the Inbox, Topics and Log: it asks the daemon's index (`lib/places-search.ts`) and never scans on the device.
 * While the box holds words it shows the answer in place of the place's own list; emptying it brings the list back. Filters: what
 * kind (agendas and topics, or tasks), open or closed, and one topic.
 */

import { SelectBox } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { usePlacesSearch } from '../../hooks/use-places.ts';
import type { AgendaCall } from '../../lib/agenda-call.ts';
import {
  PLACES_SEARCH_MAX_LENGTH,
  type SearchFilters,
  type SearchHit,
  type SearchKind,
  type SearchState,
} from '../../lib/places-search.ts';

const KINDS: readonly { readonly id: SearchKind; readonly label: string }[] = [
  { id: 'any', label: 'All' },
  { id: 'ask', label: 'Agendas and topics' },
  { id: 'card', label: 'Tasks' },
];
const KINDS_WITHOUT_TOPICS: typeof KINDS = KINDS.map(each =>
  each.id === 'ask' ? { ...each, label: 'Agendas' } : each,
);
const STATES: readonly { readonly id: SearchState; readonly label: string }[] = [
  { id: 'all', label: 'Open and closed' },
  { id: 'open', label: 'Open' },
  { id: 'closed', label: 'Closed' },
];

/** What the box says it searches: only what this machine has switched on. */
const boxWords = (topicsOff: boolean, tasksOff: boolean): string => {
  const kinds = ['agendas', ...(topicsOff ? [] : ['topics']), ...(tasksOff ? [] : ['tasks'])];
  return `Search ${kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}`}`;
};

/** What a tap on a result opens. */
export type SearchOpen =
  | { readonly kind: 'ask'; readonly ask: string; readonly ferret: string }
  | { readonly kind: 'card'; readonly id: string };

const openOf = (hit: SearchHit): SearchOpen =>
  hit.kind === 'ask' ? { kind: 'ask', ask: hit.id, ferret: hit.ferret ?? '' } : { kind: 'card', id: hit.id };

export function PlaceSearch({
  client,
  topics,
  topicsOff = false,
  tasksOff = false,
  onOpen,
  children,
}: {
  readonly client: AgendaCall;
  /** The topics the owner can narrow to. */
  readonly topics: readonly { readonly id: string; readonly title: string }[];
  /** Topics are switched off on this machine: the box does not speak of them. */
  readonly topicsOff?: boolean;
  /** Tasks are switched off on this machine: the box does not speak of them, and asks for none. */
  readonly tasksOff?: boolean;
  readonly onOpen: (target: SearchOpen) => void;
  /** The place's own list: shown while the box is empty. */
  readonly children: ReactNode;
}) {
  const { search, view } = usePlacesSearch(client);
  const [text, setText] = useState('');
  const [picked, setKind] = useState<SearchKind>('any');
  const kind = tasksOff ? 'ask' : picked;
  const [state, setState] = useState<SearchState>('all');
  const [topic, setTopic] = useState<string | undefined>();
  const filters: SearchFilters = { kind, state, ...(topic === undefined ? {} : { topic }) };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the filters are compared by their parts
  useEffect(() => search.set(text, filters), [search, text, kind, state, topic]);
  const searching = view.phase !== 'idle';
  return (
    <>
      <div className="fy-places__search" data-place-search="">
        <input
          aria-label="Search"
          className="fy-places__input"
          maxLength={PLACES_SEARCH_MAX_LENGTH}
          onChange={event => setText(event.target.value)}
          placeholder={boxWords(topicsOff, tasksOff)}
          type="search"
          value={text}
        />
        {searching ? (
          <div className="fy-places__filters" data-search-filters="">
            {tasksOff ? null : (
              <FilterGroup
                label="Kind"
                onPick={setKind}
                options={topicsOff ? KINDS_WITHOUT_TOPICS : KINDS}
                value={kind}
              />
            )}
            <FilterGroup label="State" onPick={setState} options={STATES} value={state} />
            {topics.length === 0 ? null : (
              <SelectBox
                className="fy-places__select"
                label="Topic"
                onChange={next => setTopic(next === '' ? undefined : next)}
                options={[
                  { value: '', label: 'Any topic' },
                  ...topics.map(each => ({ value: each.id, label: each.title })),
                ]}
                value={topic ?? ''}
              />
            )}
          </div>
        ) : null}
      </div>
      {searching ? (
        <Results onMore={() => search.more()} onOpen={onOpen} topicsOff={topicsOff} view={view} />
      ) : (
        children
      )}
    </>
  );
}

function FilterGroup<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  readonly label: string;
  readonly options: readonly { readonly id: T; readonly label: string }[];
  readonly value: T;
  readonly onPick: (id: T) => void;
}) {
  return (
    <fieldset className="fy-places__group">
      <legend className="fy-places__legend">{label}</legend>
      {options.map(option => (
        <button
          aria-pressed={option.id === value}
          className="kt-tab"
          data-search-filter={`${label.toLowerCase()}:${option.id}`}
          key={option.id}
          onClick={() => onPick(option.id)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

function Results({
  view,
  topicsOff,
  onMore,
  onOpen,
}: {
  readonly view: ReturnType<typeof usePlacesSearch>['view'];
  readonly topicsOff: boolean;
  readonly onMore: () => void;
  readonly onOpen: (target: SearchOpen) => void;
}) {
  if (view.phase === 'idle') return null;
  if (view.phase === 'unavailable')
    return (
      <p className="fy-asks__status" data-search-unavailable="" role="status">
        This machine can’t search yet. Update its daemon to search here.
      </p>
    );
  const hits = view.hits;
  return (
    <section aria-label="Search results" className="fy-places__section" data-search-results="">
      {view.phase === 'searching' ? (
        <p className="fy-asks__status" data-search-reading="" role="status">
          Searching…
        </p>
      ) : null}
      {view.phase === 'failed' ? (
        <p className="fy-asks__status" data-search-failed="" role="alert">
          {view.says ?? 'The search didn’t go through. Try again.'}
        </p>
      ) : null}
      {view.phase === 'done' && hits.length === 0 ? (
        <p className="fy-asks__status" data-search-empty="" role="status">
          Nothing matches.
        </p>
      ) : null}
      {view.phase === 'done' && view.incomplete ? (
        <p className="fy-asks__status" data-search-incomplete="" role="status">
          Still getting ready: some results may be missing.
        </p>
      ) : null}
      <ul className="fy-asks__rows">
        {hits.map(hit => (
          <li
            className="fy-ask-row fy-hit-row"
            data-hit={`${hit.kind}:${hit.id}`}
            key={`${hit.kind}:${hit.ferret ?? ''}:${hit.id}`}
          >
            <button className="fy-ask-row__open" onClick={() => onOpen(openOf(hit))} type="button">
              <span className="fy-ask-row__title">{hit.title}</span>
              {hit.match.line.trim() === '' ||
              hit.match.line.trim().toLowerCase() === hit.title.trim().toLowerCase() ? null : (
                <span className="fy-ask-row__summary">{hit.match.line}</span>
              )}
              <span className="fy-ask-row__meta">
                <span className="fy-ask-row__kind">
                  {hit.kind === 'card' ? 'Task' : topicsOff ? 'Agenda' : 'Agenda or topic'}
                </span>
                <span>{hit.standing}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {view.phase === 'done' && view.more ? (
        <button
          className="fy-asks__more"
          data-search-more=""
          disabled={view.loadingMore}
          onClick={onMore}
          type="button"
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}
