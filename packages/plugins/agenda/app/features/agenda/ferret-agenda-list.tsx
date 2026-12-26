/**
 * ONE FERRET'S AGENDA AS A LIST: its open asks grouped by whose turn it is (G1: one Find query, `in: 'ferret:<id>'`, the held page first). The
 * side tab and the overlay above the chat draw this same list; who draws it says what opening a row does.
 */

import type { AskRow } from '../../../contract/index.ts';
import { AskRowView } from './ask-row.tsx';
import { useAskList } from '../../hooks/use-ask-list.ts';
import { AgendaClientContext } from '../../lib/agenda-client-context.tsx';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { boardOf } from '../../lib/ask-answer.ts';
import { ferretQuery } from '../../lib/ask-find.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import { groupAsks } from '../../lib/group-asks.ts';
import { countLabel, inPlaceAnswer } from '../../lib/places.ts';
import { useRowMenu } from './row-menu.tsx';

export function FerretAgendaList({
  runtime,
  ferret,
  onOpen,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  /** Opens one item; `board` is the ferret it belongs to. */
  readonly onOpen: (row: AskRow, board: string) => void;
}) {
  const { list, names, more } = useAskList(runtime, ferretQuery(ferret));
  const { doorOf, menu } = useRowMenu({
    runtime,
    held: list.held,
    onOpen: row => onOpen(row, boardOf(row)),
    answerOf: inPlaceAnswer,
  });
  // A refused read is said, never drawn as an empty agenda: "nothing asked" and "could not read" are different facts.
  if (list.failed && list.rows.length === 0)
    return (
      <p className="fy-agenda-panel__empty" data-agenda-tab-failed="" role="alert">
        Couldn’t read this ferret’s agenda.
      </p>
    );
  const groups = groupAsks(list.rows);
  // More pages wait behind what was read: every number is a floor, and the list ends in the way to the rest.
  const cut = typeof list.next === 'string';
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
            {group.title} <span className="fy-asks__count">{countLabel(group.rows.length, cut)}</span>
          </h2>
          <ul className="fy-asks__rows">
            {group.rows.map(row => (
              <AskRowView
                from={ferretLabel(names, row.from)}
                held={list.held}
                key={row.id}
                menu={doorOf(row)}
                onOpen={onOpen}
                row={row}
              />
            ))}
          </ul>
        </section>
      ))}
      {cut && !list.held ? (
        <button className="fy-asks__more" data-asks-more="" disabled={list.reading} onClick={more} type="button">
          Show more
        </button>
      ) : null}
      {menu}
    </AgendaClientContext.Provider>
  );
}
