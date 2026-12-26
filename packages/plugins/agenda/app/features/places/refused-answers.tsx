/**
 * AN ANSWER THE MACHINE DID NOT TAKE, for an item that is in no list any more (it was closed or answered elsewhere meanwhile): one line
 * with its title and the reason, until the owner says he has seen it. An item that is still open says it on its own row.
 */

import type { AgendaOutboxRefusal } from '../outbox/agenda-outbox.ts';
import { refusedLine } from '../../lib/answer-words.ts';
import { Button } from '../../shell.ts';

export function RefusedAnswers({
  refusals,
  onSeen,
}: {
  readonly refusals: readonly AgendaOutboxRefusal[];
  readonly onSeen: (id: string) => void;
}) {
  return refusals.map(each => (
    <p className="fy-asks__status" data-refused-answer={each.itemId} key={each.id} role="alert">
      {refusedLine(each.title, each.message)}{' '}
      <Button onClick={() => onSeen(each.id)} size="sm" type="button" variant="quiet">
        OK
      </Button>
    </p>
  ));
}
