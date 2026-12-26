/**
 * INBOX: every other open agenda, in one list, under four filters (Needs you, Updates, Later, Done). Rows act in place
 * (an old ask's one-tap answer, or an agenda's got-it / recommended option), each shows its topic as a chip, and an empty list
 * is a clear "All done". The open rows are the page's own read; Done is the closed list.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList, type ShownAskList } from '../../hooks/use-ask-list.ts';
import { useJustAsked } from '../../hooks/use-just-asked.ts';
import { agendaInPlace, ROUND_CHANGED, shownReply } from '../../lib/agenda-reply.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useFresh } from '../../hooks/use-fresh.ts';
import { useSeenRows } from '../../hooks/use-seen-notices.ts';
import { CHANGED_SINCE } from '../../lib/ask-answers.ts';
import { manyFlags } from '../../lib/group-asks.ts';
import { refusedFirst } from '../../lib/refused-first.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import {
  CLOSED_QUERY,
  countLabel,
  doneOf,
  type InboxFilter,
  inboxRows,
  inPlaceAnswer,
  olderNotices,
} from '../../lib/places.ts';
import type { RequestsFeed } from './requests-feed.ts';
import type { TopicsSnapshot } from '../../lib/topic-index.ts';
import { answeredWord } from '../agenda/answered-by.ts';
import { useRowMenu } from '../agenda/row-menu.tsx';
import { InboxRow } from './inbox-row.tsx';
import { NoticePile } from './notice-pile.tsx';
import { PlaceStatus } from './place-status.tsx';
import { RefusedAnswers } from './refused-answers.tsx';

const EMPTY: Readonly<Record<InboxFilter, string>> = {
  needs: 'All done. Nothing needs an answer.',
  updates: 'All done. No updates.',
  later: 'Nothing is put away for later.',
  done: 'Nothing is done yet.',
};

/** With a Request waiting (or not known to be none), nothing here may say "All done": it is only that the agenda holds nothing more. */
const EMPTY_BESIDE_REQUESTS: Readonly<Record<InboxFilter, string>> = {
  needs: 'Nothing else needs an answer.',
  updates: 'No updates.',
  later: EMPTY.later,
  done: EMPTY.done,
};

/** What stands in for "All done" while that is not known to be true: a ferret's question is an item only after its first minute. */
const NOT_ALL_DONE = {
  yes: 'A ferret just asked something. If it still needs you in a minute, it shows here.',
  unknown: 'Checking what needs you…',
} as const;

/** The row the older notices are, and the row the Warden's many are. A page that is cut says "20+". */
const OLDER = {
  kind: 'older',
  pressOnRow: true,
  title: (rows: readonly AskRow[], cut: boolean) =>
    `${countLabel(rows.length, cut)} older ${rows.length === 1 && !cut ? 'notice' : 'notices'}`,
} as const;
const FLAGS = {
  kind: 'flags',
  pressOnRow: false,
  // Two of them may be about one ferret.
  title: (rows: readonly AskRow[], cut: boolean) => {
    const ferrets = new Set(rows.map(row => (row.about.kind === 'machine' ? row.id : row.about.ref))).size;
    return `Warden: ${countLabel(ferrets, cut)} ${ferrets === 1 && !cut ? 'ferret' : 'ferrets'} to look at`;
  },
} as const;

export function InboxPlace({
  runtime,
  open,
  filter,
  topics,
  topicRows,
  onOpen,
  onOpenTopic,
  onStale,
  onSortable,
  requests,
}: {
  readonly runtime: AgendaRuntime;
  readonly open: ShownAskList;
  /** The group above: while a Request waits, or it is not known that none does, nothing here says "All done". */
  readonly requests: RequestsFeed;
  readonly filter: InboxFilter;
  readonly topics: TopicsSnapshot;
  /** The topics on the page by id: a chip names one, and a tap opens it. */
  readonly topicRows: ReadonlyMap<string, AskRow>;
  readonly onOpen: (row: AskRow) => void;
  readonly onOpenTopic: (topic: AskRow) => void;
  /** An answer was refused because the round changed: the row's button no longer stands for anything. */
  readonly onStale: (id: string) => void;
  /** Tells the page which rows "Sort quickly" (in the head's menu) would open the deck over: Needs you and Updates only; Later and Done are not waiting. */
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
  const rows =
    filter === 'done'
      ? doneOf(closed.list.rows, open.list.held ? [] : open.list.rows)
      : refusedFirst(inboxRows(open.list.rows, filter), kept);
  const piled = filter === 'updates' ? olderNotices(rows) : filter === 'needs' ? manyFlags(rows) : [];
  const pile = filter === 'updates' ? OLDER : FLAGS;
  const cutOpen = typeof open.list.next === 'string';
  const current = piled.length === 0 ? rows : rows.filter(row => !piled.includes(row));
  const box = useRef<HTMLElement | null>(null);
  // A held list is watched by nobody, so the live one with the same rows must start the watching: held is part of what was drawn.
  const told = open.list.held
    ? 'held'
    : rows.flatMap(row => (row.noticeAs === 'told' ? [`${row.id}:${String(row.version)}`] : [])).join(',');
  useSeenRows(runtime, box, told, filter === 'updates');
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
  const { doorOf, menu } = useRowMenu({
    runtime,
    held: showing.list.held,
    onOpen,
    rowsTell: true,
    topicOf: row => {
      const found = topicRows.get(topics.topicOfAgenda.get(row.id) ?? '');
      return found === undefined ? undefined : { title: found.title, open: () => onOpenTopic(found) };
    },
  });
  // An answered row is gone at once and the next one slides under the thumb.
  const [fresh, moved] = useFresh(() => false);
  // An answer refused because its round was rewritten: the button drawn for the old one goes, and the row's round is read again.
  const stale = useRef(onStale);
  stale.current = onStale;
  useEffect(() => {
    for (const each of kept)
      if (each.itemId !== undefined && each.message === CHANGED_SINCE) stale.current(each.itemId);
  }, [kept]);

  /** What a row offers on its face: ONLY a plain "Got it". An item with more than one answer (a choice, an approval) has no button: a press opens it. */
  const offered = (row: AskRow): { readonly key: string; readonly label: string } | undefined => {
    const ask = inPlaceAnswer(row);
    if (ask !== undefined) return ask.label === 'Got it' ? { key: ask.key, label: ask.label } : undefined;
    const agenda = agendaInPlace(row, topics.shown.get(row.id));
    return agenda?.label === 'Got it' ? { key: 'agenda', label: agenda.label } : undefined;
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

  const drawn = (row: AskRow) => (
    <InboxRow
      answer={filter === 'done' ? undefined : offered(row)}
      answeredBy={answeredWord(row, open.names)}
      from={ferretLabel(open.names, row.from)}
      held={showing.list.held}
      key={row.id}
      menu={doorOf(row)}
      onAnswer={answer}
      onOpen={onOpen}
      onOpenTopic={onOpenTopic}
      refused={refusedOf(row.id)}
      row={row}
      topic={topicRows.get(topics.topicOfAgenda.get(row.id) ?? '')}
    />
  );

  return (
    <section aria-label="Inbox" className="fy-places__section" data-place-body="inbox" ref={box}>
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
        empty={notDone ?? (requests.clear ? EMPTY[filter] : EMPTY_BESIDE_REQUESTS[filter])}
        list={showing.list}
        none={rows.length === 0}
        // An open Request waits on the owner in its own group, so there is nothing to cheer (or to call done) beside it.
        pose={notDone !== undefined || !requests.clear ? undefined : filter === 'needs' ? 'cheer' : 'sit'}
      />
      <ul className="fy-asks__rows" inert={fresh}>
        {current.map(drawn)}
      </ul>
      {filter === 'updates' || filter === 'needs' ? (
        <NoticePile
          cut={cutOpen}
          held={open.list.held}
          // One pile for each filter: what one said is not said under the other.
          key={filter}
          refused={piled.some(row => refusedOf(row.id) !== undefined)}
          rows={piled}
          runtime={runtime}
          {...pile}
          title={pile.title(piled, cutOpen)}
        >
          <ul className="fy-asks__rows" inert={fresh}>
            {piled.map(drawn)}
          </ul>
        </NoticePile>
      ) : null}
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
