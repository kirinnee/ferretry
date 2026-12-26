/**
 * LOG: a VIEW over what already exists (closed agendas, archived topics, the security log, task history), newest first, never stored twice and
 * never pushed. "Show more" reads one more page of each source that has one; entries a source could still be hiding something
 * newer than are held back until then (`mergeLog`).
 */

import { useAskList } from '../../hooks/use-ask-list.ts';
import { useAuditEntries, useTaskHistory } from '../../hooks/use-places.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import type { AskList } from '../../lib/ask-store.ts';
import { ARCHIVED_QUERY, CLOSED_QUERY } from '../../lib/places.ts';
import { archivedEntry, closedEntry, logHasMore, mergeLog } from '../../lib/places-log.ts';
import { LogRow } from './log-row.tsx';
import { PlaceStatus } from './place-status.tsx';

/** A source that is not there: read to its end, with nothing in it. */
const NO_LIST: Pick<AskList, 'rows' | 'next' | 'reading' | 'failed' | 'complete'> = {
  rows: [],
  next: null,
  reading: false,
  failed: false,
  complete: true,
};

export function LogPlace({
  runtime,
  onOpen,
  onOpenCard,
  topicsOff = false,
}: {
  readonly runtime: AgendaRuntime;
  readonly onOpen: (ask: string, ferret: string) => void;
  readonly onOpenCard: (id: string) => void;
  /** Topics are switched off on this machine: the Log does not tell of archived ones. */
  readonly topicsOff?: boolean;
}) {
  const closed = useAskList(runtime, CLOSED_QUERY, { names: false });
  const topics = useAskList(runtime, ARCHIVED_QUERY, { names: false, enabled: !topicsOff });
  const archived = { list: topicsOff ? NO_LIST : topics.list, more: topics.more };
  const audit = useAuditEntries(runtime.client);
  const tasks = useTaskHistory(runtime.client);
  const sources = [
    {
      entries: closed.list.rows.filter(row => row.type !== 'topic').map(closedEntry),
      more: typeof closed.list.next === 'string',
    },
    { entries: archived.list.rows.map(archivedEntry), more: typeof archived.list.next === 'string' },
    { entries: audit, more: false },
    { entries: tasks.entries, more: tasks.more },
  ];
  const entries = mergeLog(sources);
  const more = logHasMore(sources) && !closed.list.held;
  const reading = closed.list.reading || archived.list.reading || tasks.reading;
  return (
    <section aria-label="Log" className="fy-places__section" data-place-body="log">
      <PlaceStatus
        empty="Nothing in the Log yet."
        list={{
          ...closed.list,
          complete: closed.list.complete && archived.list.complete,
          failed: closed.list.failed || archived.list.failed || tasks.failed,
          reading,
        }}
        none={entries.length === 0}
      />
      <ul className="fy-asks__rows">
        {entries.map(entry => (
          <LogRow entry={entry} key={entry.key} onOpen={onOpen} onOpenCard={onOpenCard} />
        ))}
      </ul>
      {more ? (
        <button
          className="fy-asks__more"
          data-asks-more=""
          disabled={reading}
          onClick={() => {
            if (typeof closed.list.next === 'string') closed.more();
            if (typeof archived.list.next === 'string') archived.more();
            if (tasks.more) tasks.loadMore();
          }}
          type="button"
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}
