/**
 * THE ROWS OF ONE FERRET'S AGENDA, beside its chat and above its message box: the Inbox's own row (`places/inbox-row.tsx`), so an item looks and
 * answers the same wherever it stands. The heading above says whose turn it is and the chat says whose agenda it is, so a row says neither.
 */

import type { ReactNode } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useItemWaits } from '../../hooks/use-item-waits.ts';
import { useListAnswers } from '../../hooks/use-row-answers.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { type FerretName, ferretLabel } from '../../lib/ferret-names.ts';
import { inPlaceAnswer } from '../../lib/places.ts';
import { repliedWords } from '../../lib/with-ferret.ts';
import { InboxRow } from '../places/inbox-row.tsx';
import { useRowMenu } from './row-menu.tsx';

export function useFerretRows({
  runtime,
  ferret,
  rows,
  names,
  held,
  onOpen,
}: {
  readonly runtime: AgendaRuntime;
  /** Whose agenda it is: never said on a row. */
  readonly ferret?: string | undefined;
  /** Every row of the list, whatever group it stands in. */
  readonly rows: readonly AskRow[];
  /** Given by a list that reads them: an item ANOTHER ferret raised about this one then says who. */
  readonly names?: ReadonlyMap<string, FerretName> | undefined;
  readonly held: boolean;
  readonly onOpen: (row: AskRow) => void;
}): { readonly draw: (rows: readonly AskRow[]) => ReactNode; readonly menu: ReactNode } {
  const { offered, answer, refusedOf, fresh } = useListAnswers(runtime, rows, held);
  const { doorOf, menu } = useRowMenu({
    runtime,
    held,
    onOpen,
    // What the row says on its face is not said again in its menu; any other one-tap answer is there.
    answerOf: row => (offered(row) === undefined ? inPlaceAnswer(row) : undefined),
    rowsTell: true,
  });
  const { waits } = useItemWaits(runtime);
  const other = (row: AskRow): string | undefined => {
    const who = ferretOf(row);
    return names === undefined || who === ferret ? undefined : ferretLabel(names, who);
  };
  return {
    draw: some => (
      <ul className="fy-asks__rows" inert={fresh}>
        {some.map(row => (
          <InboxRow
            answer={row.reply === undefined ? offered(row) : undefined}
            replied={
              row.reply === undefined
                ? undefined
                : repliedWords(row.reply, ferretLabel(runtime.names.getSnapshot(), row.reply.ferret))
            }
            waitsFor={
              row.snoozedUntil === undefined ? undefined : waits.waits.find(each => each.ask === row.id)?.on.short
            }
            from={other(row)}
            held={held}
            key={row.id}
            menu={doorOf(row)}
            onAnswer={answer}
            onOpen={onOpen}
            onOpenTopic={() => undefined}
            refused={refusedOf(row.id)}
            row={row}
            topic={undefined}
          />
        ))}
      </ul>
    ),
    menu,
  };
}
