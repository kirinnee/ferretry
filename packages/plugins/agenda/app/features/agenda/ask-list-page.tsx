/**
 * THE AGENDA PAGE (G1, PLAN §8): one list in three groups — Needs you, Waiting on a ferret, For your information — read as ONE
 * Find query and drawn from the page this device already holds before the machine has answered.
 *
 * "Nothing needs you" is said only when a live read reached the end of the list and the group is empty: a held page, a first
 * page with more behind it and a failed read never make it true (`lib/ask-store.ts`). The same holds for a group's count: a held
 * page is not counted, and a list that did not reach its end says 'n+', never a wrong exact number.
 */

import type { ReactNode } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList } from '../../hooks/use-ask-list.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { AGENDA_QUERY } from '../../lib/ask-find.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import { groupAsks } from '../../lib/group-asks.ts';
import { pacificClock } from '../../lib/ask-time.ts';
import { ClearAgentsControl } from './clear-agents.tsx';
import { AskRowView } from './ask-row.tsx';

export interface AskListPageProps {
  readonly runtime: AgendaRuntime;
  /** The page's banner slot (Access: "Notifications are off for this machine"). */
  readonly banner?: ReactNode;
  readonly onOpen: (row: AskRow, ferret: string) => void;
}

/** The sentence under the groups when there is nothing to draw, or something to say about what is drawn. */
function Status({
  held,
  failed,
  reading,
  complete,
  empty,
  savedAt,
}: {
  readonly held: boolean;
  readonly failed: boolean;
  readonly reading: boolean;
  readonly complete: boolean;
  readonly empty: boolean;
  readonly savedAt: number | undefined;
}) {
  if (held)
    return (
      <p className="fy-asks__status" data-asks-held="" role="status">
        {savedAt === undefined ? 'Showing what this device holds.' : `As of ${pacificClock(savedAt)}.`} Updating…
      </p>
    );
  if (failed)
    return (
      <p className="fy-asks__status" data-asks-failed="" role="alert">
        Couldn’t reach this machine{empty ? '.' : ': showing the last list it gave.'}
      </p>
    );
  if (empty && complete)
    return (
      <p className="fy-asks__status" data-asks-empty="" role="status">
        Nothing needs you.
      </p>
    );
  if (empty || reading)
    return (
      <p className="fy-asks__status" data-asks-reading="" role="status">
        Reading…
      </p>
    );
  return null;
}

export function AskListPage({ runtime, banner, onOpen }: AskListPageProps) {
  const { list, names, more } = useAskList(runtime, AGENDA_QUERY);
  const groups = groupAsks(list.rows);
  const target = { daemonId: runtime.connection.daemonId, name: runtime.name, connection: runtime.connection };
  return (
    <main className="fy-asks" data-asks-page="">
      <header className="fy-asks__head">
        <h1 className="fy-asks__title">Agenda</h1>
        <ClearAgentsControl port={runtime.clearPort} targets={[target]} />
      </header>
      {banner}
      <Status
        complete={list.complete}
        empty={list.rows.length === 0}
        failed={list.failed}
        held={list.held}
        reading={list.reading}
        savedAt={list.savedAt}
      />
      {groups.map(group => (
        <section aria-label={group.title} className="fy-asks__group" data-asks-group={group.id} key={group.id}>
          <h2 className="fy-asks__group-title">
            {group.title}{' '}
            {list.held ? null : (
              <span className="fy-asks__count" data-asks-count-partial={list.complete ? undefined : ''}>
                {list.complete ? group.rows.length : `${group.rows.length}+`}
              </span>
            )}
          </h2>
          <ul className="fy-asks__rows">
            {group.rows.map(row => (
              <AskRowView from={ferretLabel(names, row.from)} held={list.held} key={row.id} onOpen={onOpen} row={row} />
            ))}
          </ul>
        </section>
      ))}
      {typeof list.next === 'string' && !list.held ? (
        <button className="fy-asks__more" data-asks-more="" disabled={list.reading} onClick={more} type="button">
          Show more
        </button>
      ) : null}
    </main>
  );
}
