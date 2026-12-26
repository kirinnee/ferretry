/**
 * INBOX: every other open agenda, in one list, under four filters (Needs an answer, Updates, Later, Done). Rows act in place
 * (an old ask's one-tap answer, or an agenda's got-it / recommended option), each shows its topic as a chip, and an empty list
 * is a clear "All done". The open rows are the page's own read (shared with Requests); Done is the closed list.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList, type ShownAskList } from '../../hooks/use-ask-list.ts';
import { useJustAsked } from '../../hooks/use-just-asked.ts';
import { agendaInPlace, opensFirst, ROUND_CHANGED, shownReply } from '../../lib/agenda-reply.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useFresh } from '../../hooks/use-fresh.ts';
import { CHANGED_SINCE } from '../../lib/ask-answers.ts';
import { refusedFirst } from '../../lib/refused-first.ts';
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
import { RefusedAnswers } from './refused-answers.tsx';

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
  onSortable,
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
  /** Tells the page which rows "Sort quickly" (in the head's menu) would open the deck over: Needs an answer and Updates only; Later and Done are not waiting. */
  readonly onSortable: (rows: readonly AskRow[] | undefined) => void;
}) {
  // Done is the only filter that reads the closed list: the others draw from the page's one open read.
  const closed = useAskList(runtime, CLOSED_QUERY, { names: false, enabled: filter === 'done' });
  const showing = filter === 'done' ? closed : open;
  const daemon = runtime.connection.daemonId;
  // What the machine did not take is kept on this device until the owner has seen it: such an item stands first, with the reason.
  const { outbox } = runtime.answers;
  const allRefusals = useSyncExternalStore(outbox.subscribe, outbox.refusals, outbox.refusals);
  const kept = useMemo(() => allRefusals.filter(each => each.daemonId === daemon), [allRefusals, daemon]);
  const rows = filter === 'done' ? doneOf(closed.list.rows) : refusedFirst(inboxRows(open.list.rows, filter), kept);
  const counts = inboxCounts(open.list.rows);
  const sortKey = rows.map(each => each.id).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rows are compared by their ids
  useEffect(() => {
    onSortable((filter === 'needs' || filter === 'updates') && rows.length > 0 ? rows : undefined);
    return () => onSortable(undefined);
  }, [filter, sortKey]);
  // Asked only when "All done" is about to be said: a list that is read to its end and holds nothing for you.
  const clear = filter === 'needs' && rows.length === 0 && open.list.complete && !open.list.held && !open.list.failed;
  const justAsked = useJustAsked(runtime, clear);
  const notDone = clear && justAsked !== 'no' ? NOT_ALL_DONE[justAsked] : undefined;
  // A tap that never left this device (its button stood for nothing any more), by the row's id.
  const [unsent, setUnsent] = useState<ReadonlyMap<string, string>>(new Map());
  const refusedOf = (id: string): string | undefined =>
    unsent.get(id) ?? kept.findLast(each => each.itemId === id)?.message;
  const sending = useRef(new Set<string>());
  // No answer in the menu: an Inbox row has its one-tap answer on its face.
  const { doorOf, menu } = useRowMenu({ runtime, held: showing.list.held, onOpen, rowsTell: true });
  // An answered row is gone at once and the next one slides under the thumb.
  const [fresh, moved] = useFresh(() => false);
  // An answer refused because its round was rewritten: the button drawn for the old one goes, and the row's round is read again.
  const stale = useRef(onStale);
  stale.current = onStale;
  useEffect(() => {
    for (const each of kept)
      if (each.itemId !== undefined && each.message === CHANGED_SINCE) stale.current(each.itemId);
  }, [kept]);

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
      setUnsent(before => new Map([...before].filter(([id]) => id !== row.id)));
      const ask = inPlaceAnswer(row);
      // An agenda is answered with the round its button was drawn for, never the one it is at when the tap lands.
      const round = ask === undefined ? shownReply(topics.shown.get(row.id)) : undefined;
      if (ask === undefined && round === undefined) {
        sending.current.delete(row.id);
        setUnsent(before => new Map(before).set(row.id, ROUND_CHANGED));
        onStale(row.id);
        return;
      }
      moved();
      // The row is gone in this frame. What the machine says comes later, and only a no brings the row back.
      const posted =
        ask !== undefined
          ? runtime.answers.post(daemon, row, { route: 'act', body: ask.body('') })
          : runtime.answers.reply(daemon, row, { etag: round?.etag ?? '' }, round?.reply ?? { type: 'got-it' });
      posted
        .then(({ outcome }) => outcome)
        .catch(() => undefined)
        .finally(() => sending.current.delete(row.id));
    },
    [runtime, daemon, topics, onStale, moved],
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

      <RefusedAnswers
        onSeen={id => outbox.dismissRefusal(id)}
        // Only what no row can say: the item was closed or answered elsewhere meanwhile, so it stands in no list.
        refusals={
          open.list.complete && !open.list.held
            ? kept.filter(each => !open.list.rows.some(row => row.id === each.itemId))
            : []
        }
      />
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
      <ul className="fy-asks__rows" inert={fresh}>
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
            refused={refusedOf(row.id)}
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
