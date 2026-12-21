import type { CardWait } from '../../../contract/port.ts';
import type { TaskView } from '../../../contract/wire.ts';
import { taskCategory, type LaneSets } from './graph.ts';
import { isOpenOnBoard } from './query.ts';
import { BoardUnavailableError } from './errors.ts';

/** Narrow the existing sweep snapshot, retaining targets that closed but still block a release or merge wait. */
export function cardWaits(snapshot: {
  readonly views: readonly TaskView[];
  readonly laneSets: LaneSets;
  readonly quarantined: readonly unknown[];
}): readonly CardWait[] {
  if (snapshot.quarantined.length > 0) throw new BoardUnavailableError('wait snapshot has quarantined cards');
  const byId = new Map(snapshot.views.map(card => [JSON.stringify([card.machineId, card.id]), card]));
  const waits: CardWait[] = [];
  for (const card of snapshot.views) {
    if (!isOpenOnBoard(taskCategory(card, snapshot.laneSets), card.dropped !== null)) continue;
    for (const on of card.blockedBy) {
      const target = byId.get(JSON.stringify([on.machineId ?? card.machineId, on.id]));
      if (target !== undefined) waits.push({ card, target });
    }
  }
  return waits;
}
