/**
 * INBOX: every other open agenda, in one list, under four filters (Needs you, Updates, Later, Done). Rows act in place
 * (an old ask's one-tap answer, or an agenda's got-it / recommended option), each shows its topic as a chip, and an empty list
 * is a clear "All done". The open rows are the page's own read; Done is the closed list.
 */

import { useEffect, useRef } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList, type ShownAskList } from '../../hooks/use-ask-list.ts';
import { useJustAsked } from '../../hooks/use-just-asked.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useRowAnswers } from '../../hooks/use-row-answers.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { CHANGED_SINCE } from '../../lib/ask-answers.ts';
import { refusedFirst } from '../../lib/refused-first.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import { CLOSED_QUERY, doneOf, type InboxFilter, inboxRows } from '../../lib/places.ts';
import type { RequestsFeed } from './requests-feed.ts';
import type { TopicsSnapshot } from '../../lib/topic-index.ts';
import { answeredWord } from '../agenda/answered-by.ts';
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
  // What the machine did not take is kept on this device until the owner has seen it: such an item stands first, with the reason.
  const { offered, answer, refusedOf, kept, fresh } = useRowAnswers({ runtime, shown: topics.shown, onStale });
  const rows = filter === 'done' ? doneOf(closed.list.rows) : refusedFirst(inboxRows(open.list.rows, filter), kept);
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
  // An answer refused because its round was rewritten: the button drawn for the old one goes, and the row's round is read again.
  const stale = useRef(onStale);
  stale.current = onStale;
  useEffect(() => {
    for (const each of kept)
      if (each.itemId !== undefined && each.message === CHANGED_SINCE) stale.current(each.itemId);
  }, [kept]);

  return (
    <section aria-label="Inbox" className="fy-places__section" data-place-body="inbox">
      <RefusedAnswers
        onSeen={id => runtime.answers.outbox.dismissRefusal(id)}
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
        none={rows.length === 0 && !(filter === 'later' && requests.parked.length > 0)}
        // An open Request waits on the owner in its own group, so there is nothing to cheer (or to call done) beside it.
        pose={notDone !== undefined || !requests.clear ? undefined : filter === 'needs' ? 'cheer' : 'sit'}
      />
      <ul className="fy-asks__rows" inert={fresh}>
        {rows.map(row => (
          <InboxRow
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
