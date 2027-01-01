/**
 * THE END OF ONE FERRET'S ITEMS, over the message box of its chat, where "Answered: Monday" stands: what `deck-end.ts` says of it. The question about
 * the skipped ones stays until he acts; what only tells goes by itself. While something of this ferret waits, a Request too, or while it is not known
 * that nothing does, nothing is said.
 */

import { X } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { useAskList } from '../../hooks/use-ask-list.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { ferretRequestsQuery } from '../../lib/ask-find.ts';
import type { AskList } from '../../lib/ask-store.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import { ferretOrder } from '../../lib/ferret-order.ts';
import { ferretPass } from '../../lib/ferret-pass.ts';
import { inboxRows, parkedRequestsOf, requestsOf } from '../../lib/places.ts';
import { Button } from '../../shell.ts';
import { ferretEnd, REVIEW_FERRET, mayBeMore, putOffOf } from '../deck/deck-end.ts';
import { PutOffLine } from '../deck/put-off-line.tsx';

export function FerretEnd({
  runtime,
  ferret,
  list,
  onOpen,
  onList,
  standing,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  /** This ferret's own list, as the number beside the message box counts it. */
  readonly list: AskList;
  readonly onOpen: (row: AskRow) => void;
  /** Opens this ferret's list, where the items he put off stand. A Request he put off is not in it. */
  readonly onList: (() => void) | undefined;
  /** The one item that waits, when it stands here with its answers. */
  readonly standing: AskRow['id'] | undefined;
}) {
  const daemon = runtime.connection.daemonId;
  const of = `${daemon}/${ferret}`;
  const read = () => ferretPass.of(of);
  const pass = useSyncExternalStore(ferretPass.subscribe, read, read);
  const names = useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot);
  const { moving } = runtime.answers;
  const moves = useSyncExternalStore(moving.subscribe, moving.snapshot, moving.snapshot);
  // Read at the end only: a Request of this ferret is no item, and "nothing more" would be wrong beside one.
  const requests = useAskList(runtime, ferretRequestsQuery(ferret), { names: false, enabled: pass?.ended === true });
  // The skipped one itself, with its answers, is the second look: asked beside it, it would stand here twice. Put away there, it is not asked about either.
  const seen = pass?.ended === true && standing !== undefined && pass.skipped.has(standing);
  useEffect(() => {
    if (seen) ferretPass.away(of);
  }, [seen, of]);
  if (pass?.ended !== true || seen) return null;
  // Whatever the number counts, also an item another ferret raised about this one.
  const needs = ferretOrder(inboxRows(list.rows, 'needs'), []);
  const later = inboxRows(list.rows, 'later');
  const end = ferretEnd({
    name: ferretLabel(names, ferret) ?? 'this ferret',
    needs,
    skipped: pass.skipped,
    requests: requestsOf(requests.list.rows).length,
    // The Requests as they were read at an earlier end say nothing about this one.
    // A move of this ferret the computer is still making may ask again: until then it is not known that nothing more comes.
    unknown:
      mayBeMore(list, requests.list) ||
      (requests.list.readAt ?? 0) < pass.endedAt ||
      moves.some(each => !each.done && each.daemonId === daemon && ferretOf(each.row) === ferret),
    putOff: putOffOf([...later, ...parkedRequestsOf(requests.list.rows)]),
  });
  if (end === undefined) return null;
  if (end.kind === 'skipped')
    return (
      <div className="fy-ferret-end" data-ferret-end="skipped" role="status">
        <span>{end.title}</span>
        <Button
          data-ferret-end-again=""
          onClick={() => {
            const first = needs.find(row => pass.skipped.has(row.id));
            ferretPass.again(of);
            if (first !== undefined) onOpen(first);
          }}
          type="button"
          variant="secondary"
        >
          {REVIEW_FERRET}
        </Button>
        <Button
          aria-label="Put this away, they stay on your agenda"
          data-ferret-end-away=""
          onClick={() => ferretPass.away(of)}
          type="button"
          variant="quiet"
        >
          <X aria-hidden="true" size={16} />
        </Button>
      </div>
    );
  if (!pass.news) return null;
  return (
    <div className="fy-ferret-end" data-ferret-end={end.kind} role="status">
      {end.putOff === undefined ? (
        <span>{end.title}</span>
      ) : (
        <PutOffLine before={end.title} onShow={later.length === 0 ? undefined : onList} putOff={end.putOff} />
      )}
    </div>
  );
}
