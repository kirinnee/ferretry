/**
 * INBOX: every other open agenda, in one list, under four filters (Needs an answer, Updates, Later, Done). Rows act in place
 * (an old ask's one-tap answer, or an agenda's got-it / recommended option), each shows its topic as a chip, and an empty list
 * is a clear "All done". The open rows are the page's own read (shared with Requests); Done is the closed list.
 */

import { useCallback, useRef, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList, type ShownAskList } from '../../hooks/use-ask-list.ts';
import { useJustAsked } from '../../hooks/use-just-asked.ts';
import { useTopicsOff } from '../../hooks/use-topics-off.ts';
import { agendaInPlace, opensFirst, replyToAgenda, ROUND_CHANGED } from '../../lib/agenda-reply.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import {
  CLOSED_QUERY,
  countLabel,
  doneOf,
  INBOX_FILTER_LABELS,
  INBOX_FILTERS,
  type InboxFilter,
  inboxCounts,
  inboxRows,
  inPlaceAnswer,
  opensInstead,
  requestsOf,
} from '../../lib/places.ts';
import type { TopicsSnapshot } from '../../lib/topic-index.ts';
import { useRowMenu } from '../agenda/row-menu.tsx';
import { InboxRow } from './inbox-row.tsx';
import { PlaceStatus } from './place-status.tsx';
import { SortButton } from './sort-button.tsx';

const EMPTY: Readonly<Record<InboxFilter, string>> = {
  needs: 'All done. Nothing needs an answer.',
  updates: 'All done. No updates.',
  later: 'Nothing is put away for later.',
  done: 'Nothing is done yet.',
};

/** What stands in for "All done" while that is not known to be true: a ferret's question is an item only after its first minute. */
const NOT_ALL_DONE = {
  yes: 'A ferret just asked something. If it still needs you in a minute, it shows here.',
  unknown: 'Checking what needs you…',
} as const;

export function InboxPlace({
  runtime,
  open,
  filter,
  onFilter,
  cut,
  topics,
  topicRows,
  onOpen,
  onOpenTopic,
  onStale,
  onSort,
}: {
  readonly runtime: AgendaRuntime;
  readonly open: ShownAskList;
  readonly filter: InboxFilter;
  readonly onFilter: (filter: InboxFilter) => void;
  /** The open read was cut (more pages wait behind it): the counts on the filters are floors. */
  readonly cut: boolean;
  readonly topics: TopicsSnapshot;
  /** The topics on the page by id: a chip names one, and a tap opens it. */
  readonly topicRows: ReadonlyMap<string, AskRow>;
  readonly onOpen: (row: AskRow) => void;
  readonly onOpenTopic: (topic: AskRow) => void;
  /** An answer was refused because the round changed: the row's button no longer stands for anything. */
  readonly onStale: (id: string) => void;
  /** Opens the card deck over these rows (Needs an answer and Updates only; Later and Done are not waiting). */
  readonly onSort: (rows: readonly AskRow[]) => void;
}) {
  // Done is the only filter that reads the closed list: the others draw from the page's one open read.
  const closed = useAskList(runtime, CLOSED_QUERY, { names: false, enabled: filter === 'done' });
  const showing = filter === 'done' ? closed : open;
  const rows = filter === 'done' ? doneOf(closed.list.rows) : inboxRows(open.list.rows, filter);
  const counts = inboxCounts(open.list.rows);
  const daemon = runtime.connection.daemonId;
  const topicsOff = useTopicsOff(daemon);
  // Asked only when "All done" is about to be said: a list that is read to its end and holds nothing for you.
  const clear = filter === 'needs' && rows.length === 0 && open.list.complete && !open.list.held && !open.list.failed;
  const justAsked = useJustAsked(runtime, clear);
  const notDone = clear && justAsked !== 'no' ? NOT_ALL_DONE[justAsked] : undefined;
  // A row leaves the list the moment it is answered, so what the machine refused lives here, by the row's id.
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(new Map());
  const sending = useRef(new Set<string>());
  // No answer in the menu: an Inbox row has its one-tap answer on its face.
  const { doorOf, menu } = useRowMenu({ runtime, held: showing.list.held, onOpen });

  /** What a row says instead of an answer it must not give; it then opens the item. */
  const insteadOf = (row: AskRow): ReturnType<typeof opensInstead> => {
    const shown = topics.shown.get(row.id);
    return opensInstead(row, shown !== undefined, opensFirst(row, shown));
  };

  /** What a row offers on its face: an old ask's one-tap answer, or an agenda's got-it or recommended option. */
  const offered = (row: AskRow): { readonly key: string; readonly label: string } | undefined => {
    const ask = inPlaceAnswer(row);
    if (ask !== undefined) return { key: ask.key, label: ask.label };
    const shown = topics.shown.get(row.id);
    const agenda = agendaInPlace(row, shown);
    if (agenda !== undefined) return { key: 'agenda', label: agenda.label };
    // A raiser that does not act on the answer: the row opens the item instead of giving a button that changes nothing.
    const opens = insteadOf(row);
    return opens === undefined ? undefined : { key: 'open', label: opens };
  };

  const answer = useCallback(
    (row: AskRow) => {
      if (sending.current.has(row.id)) return;
      sending.current.add(row.id);
      setRefusals(before => new Map([...before].filter(([id]) => id !== row.id)));
      const ask = inPlaceAnswer(row);
      const done =
        ask !== undefined
          ? runtime.answers.give(daemon, row, ask.body(''))
          : (async () => {
              // The agenda answer route is not the outbox's: the row is hidden while it goes, and put back if it is refused.
              runtime.store.settle(daemon, row.id);
              try {
                // An agenda is answered with the round its button was drawn for, never the one it is at when the tap lands.
                await replyToAgenda(runtime.client, row.id, topics.shown.get(row.id), topicsOff);
                runtime.store.confirm(daemon, row.id);
                await runtime.store.refresh(daemon, runtime.client);
              } catch (failure) {
                runtime.store.confirm(daemon, row.id);
                runtime.store.restore(daemon, row.id, row);
                if (failure instanceof Error && failure.message === ROUND_CHANGED) onStale(row.id);
                throw failure;
              }
            })();
      done
        .catch((failure: unknown) =>
          setRefusals(before =>
            new Map(before).set(row.id, failure instanceof Error ? failure.message : 'That did not go through.'),
          ),
        )
        .finally(() => sending.current.delete(row.id));
    },
    [runtime, daemon, topics, topicsOff, onStale],
  );

  return (
    <section aria-label="Inbox" className="fy-places__section" data-place-body="inbox">
      <fieldset className="fy-places__filters">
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
      {filter === 'needs' || filter === 'updates' ? (
        <SortButton onSort={() => onSort(rows)} rows={rows.length} />
      ) : null}
      <PlaceStatus
        empty={notDone ?? EMPTY[filter]}
        list={showing.list}
        none={rows.length === 0}
        // An open Request waits on the owner in its own place, so there is nothing to cheer (or to call done) beside it.
        pose={
          notDone !== undefined || requestsOf(open.list.rows).length > 0
            ? undefined
            : filter === 'needs'
              ? 'cheer'
              : 'sit'
        }
      />
      <ul className="fy-asks__rows">
        {rows.map(row => (
          <InboxRow
            answer={filter === 'done' ? undefined : offered(row)}
            from={ferretLabel(open.names, row.from)}
            held={showing.list.held}
            key={row.id}
            menu={doorOf(row)}
            onAnswer={insteadOf(row) === undefined ? answer : onOpen}
            reserve={filter !== 'done' && row.type === 'agenda' && row.state === 'open' && row.waiting === 'owner'}
            onOpen={onOpen}
            onOpenTopic={onOpenTopic}
            refused={refusals.get(row.id)}
            row={row}
            topic={topicRows.get(topics.topicOfAgenda.get(row.id) ?? '')}
          />
        ))}
      </ul>
      {menu}
      {typeof showing.list.next === 'string' && !showing.list.held ? (
        <button
          className="fy-asks__more"
          data-asks-more=""
          disabled={showing.list.reading}
          onClick={showing.more}
          type="button"
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}
