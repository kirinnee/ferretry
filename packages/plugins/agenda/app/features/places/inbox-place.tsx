/**
 * INBOX: every other open agenda, in one list, under four filters (Needs you, Updates, Later, Done). Rows act in place
 * (an old ask's one-tap answer, or an agenda's got-it / recommended option), each shows its topic as a chip, and an empty list
 * is a clear "All done". The open rows are the page's own read; Done is the closed list.
 */

import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useItemWaits } from '../../hooks/use-item-waits.ts';
import { useAskList, type ShownAskList } from '../../hooks/use-ask-list.ts';
import { useJustAsked } from '../../hooks/use-just-asked.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useRowAnswers } from '../../hooks/use-row-answers.ts';
import { useSeenRows } from '../../hooks/use-seen-notices.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { manyFlags } from '../../lib/group-asks.ts';
import { inPlace, isMoveQuestion, movingWords } from '../../lib/moving-items.ts';
import { refusedFirst } from '../../lib/refused-first.ts';
import { calledBy, ferretLabel } from '../../lib/ferret-names.ts';
import { CLOSED_QUERY, countLabel, doneOf, type InboxFilter, inboxRows, olderNotices } from '../../lib/places.ts';
import type { RequestsFeed } from './requests-feed.ts';
import type { TopicsSnapshot } from '../../lib/topic-index.ts';
import { answeredWord } from '../agenda/answered-by.ts';
import { useRowMenu } from '../agenda/row-menu.tsx';
import { JoinedItems, useJoinedItems } from './joined-items.tsx';
import { putOffOf } from '../deck/deck-end.ts';
import { PutOffLine } from '../deck/put-off-line.tsx';
import { InboxRow, MovingRow } from './inbox-row.tsx';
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
  onLater,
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
  /** Tells the page which rows "Answer quickly" (the button in the head's line) would open the deck over: Needs you and Updates only; Later and Done are not waiting. */
  readonly onSortable: (rows: readonly AskRow[] | undefined) => void;
  /** Shows what is put off. */
  readonly onLater: () => void;
}) {
  // Done is the only filter that reads the closed list: the others draw from the page's one open read.
  const closed = useAskList(runtime, CLOSED_QUERY, { names: false, enabled: filter === 'done' });
  const showing = filter === 'done' ? closed : open;
  // An item that was joined into another is put away, so the closed list does not hold it: Done says it with its Undo.
  const joined = useJoinedItems(runtime, filter === 'done');
  // What the machine did not take is kept on this device until the owner has seen it: such an item stands first, with the reason.
  const { offered, answer, refusedOf, kept, fresh } = useRowAnswers({ runtime, shown: topics.shown, onStale });
  const rows =
    filter === 'done'
      ? doneOf(closed.list.rows, open.list.held ? [] : open.list.rows)
      : refusedFirst(inboxRows(open.list.rows, filter), kept);
  const piled = filter === 'updates' ? olderNotices(rows) : filter === 'needs' ? manyFlags(rows) : [];
  // A move the owner picked stays in its place until the computer has answered. One that was made goes at once when the same ferret is asked about again.
  const { moving } = runtime.answers;
  const allMoving = useSyncExternalStore(moving.subscribe, moving.snapshot, moving.snapshot);
  /** What the list of ferrets calls it; none while that is not read, for an id is no name to the owner. */
  const nameOf = (row: AskRow): string | undefined => {
    const ferret = ferretOf(row);
    return ferret === undefined ? undefined : calledBy(open.names, ferret);
  };
  const moves =
    filter === 'needs'
      ? allMoving.filter(
          ({ daemonId, row, done }) =>
            daemonId === runtime.connection.daemonId &&
            !(done && open.list.rows.some(each => isMoveQuestion(each) && ferretOf(each) === ferretOf(row))),
        )
      : [];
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
  const clear =
    filter === 'needs' &&
    rows.length === 0 &&
    moves.length === 0 &&
    open.list.complete &&
    !open.list.held &&
    !open.list.failed;
  const justAsked = useJustAsked(runtime, clear);
  // Nothing waits, and something is put off: said under it, with the way there.
  const putOff = clear ? putOffOf([...inboxRows(open.list.rows, 'later'), ...requests.parked]) : undefined;
  const notDone = clear && justAsked !== 'no' ? NOT_ALL_DONE[justAsked] : undefined;
  // No answer in the menu: an Inbox row has its one-tap answer on its face.
  const { doorOf, menu } = useRowMenu({
    runtime,
    held: showing.list.held,
    onOpen,
    rowsTell: true,
    topicOf: row => {
      const found = topicRows.get(topics.topicOfAgenda.get(row.id) ?? '');
      return found === undefined ? undefined : () => onOpenTopic(found);
    },
  });

  const { waits } = useItemWaits(runtime);
  const drawn = (row: AskRow) => (
    <InboxRow
      waitsFor={row.snoozedUntil === undefined ? undefined : waits.waits.find(each => each.ask === row.id)?.on.short}
      answer={filter === 'done' ? undefined : offered(row)}
      answeredBy={answeredWord(row, open.names)}
      from={ferretLabel(open.names, ferretOf(row))}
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
        onSeen={id => runtime.answers.dismissRefusal(id)}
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
        // A Request put off stands under Later in the fold above this list: the list is not empty to the eye, so it says nothing is put away.
        none={
          rows.length === 0 &&
          moves.length === 0 &&
          joined.lines.length === 0 &&
          !(filter === 'later' && requests.parked.length > 0)
        }
        // An open Request waits on the owner in its own group, so there is nothing to cheer (or to call done) beside it.
        pose={notDone !== undefined || !requests.clear ? undefined : filter === 'needs' ? 'cheer' : 'sit'}
      />
      {putOff === undefined || putOff.count === 0 ? null : <PutOffLine onShow={onLater} putOff={putOff} />}
      <JoinedItems lines={joined.lines} onBack={joined.reload} onOpen={onOpen} runtime={runtime} />
      <ul className="fy-asks__rows" inert={fresh}>
        {(moves.length === 0
          ? current
          : refusedFirst(
              inboxRows(
                moves.reduce((all, each) => inPlace(all, each.row), open.list.rows),
                'needs',
              ),
              kept,
            ).filter(row => !piled.includes(row))
        ).map(row => {
          const move = moves.find(each => each.row.id === row.id);
          return move === undefined ? (
            drawn(row)
          ) : (
            <MovingRow
              key={row.id}
              row={row}
              words={movingWords(move, nameOf(row), !open.list.held && !open.list.failed)}
            />
          );
        })}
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
