/**
 * The `ferret.side` panel `ferret-agenda`: one ferret's agenda, its open asks grouped by whose turn it is (G1: one Find query,
 * `in: 'ferret:<id>'`, the held page first). An ask opens on its own page.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { useCallback } from 'react';
import { AskRowView } from '../features/agenda/ask-row.tsx';
import { useAskList } from '../hooks/use-ask-list.ts';
import { AgendaClientContext } from '../lib/agenda-client-context.tsx';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ferretQuery } from '../lib/ask-find.ts';
import { ferretLabel } from '../lib/ferret-names.ts';
import { groupAsks } from '../lib/group-asks.ts';
import { useRouter } from '../shell.ts';

function FerretAsks({ runtime, ferret }: { readonly runtime: AgendaRuntime; readonly ferret: string }) {
  const { navigate } = useRouter();
  const links = useAgendaLinks();
  const daemon = runtime.connection.daemonId;
  const { list, names } = useAskList(runtime, ferretQuery(ferret));
  const open = useCallback(
    (row: { readonly id: string }, board: string) => navigate(links.askInChat(daemon, board, row.id)),
    [navigate, links, daemon],
  );
  // A refused read is said, never drawn as an empty agenda: "nothing asked" and "could not read" are different facts.
  if (list.failed && list.rows.length === 0)
    return (
      <p className="fy-agenda-panel__empty" data-agenda-tab-failed="" role="alert">
        Couldn’t read this ferret’s agenda.
      </p>
    );
  const groups = groupAsks(list.rows);
  if (groups.length === 0)
    return (
      <p className="fy-agenda-panel__empty" data-agenda-tab-empty="" role="status">
        {list.complete ? 'Nothing asked.' : 'Reading…'}
      </p>
    );
  return (
    <AgendaClientContext.Provider value={runtime.client}>
      {groups.map(group => (
        <section aria-label={group.title} className="fy-asks__group" data-asks-group={group.id} key={group.id}>
          <h2 className="fy-asks__group-title">
            {group.title} <span className="fy-asks__count">{group.rows.length}</span>
          </h2>
          <ul className="fy-asks__rows">
            {group.rows.map(row => (
              <AskRowView from={ferretLabel(names, row.from)} held={list.held} key={row.id} onOpen={open} row={row} />
            ))}
          </ul>
        </section>
      ))}
    </AgendaClientContext.Provider>
  );
}

export function createAgendaPanel(runtime: AgendaRuntime) {
  return function AgendaPanel({ subject }: PanelProps) {
    if (subject === undefined) return null;
    return <FerretAsks ferret={subject} runtime={runtime} />;
  };
}
