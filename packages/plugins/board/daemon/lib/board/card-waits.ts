import type { CardWait } from '../../../contract/port.ts';
import type { TaskId } from '../../../contract/refs.ts';
import type { TaskView } from '../../../contract/wire.ts';
import { taskCategory, type LaneSets } from './graph.ts';
import { isOpenOnBoard } from './query.ts';
import { BoardUnavailableError } from './errors.ts';

/**
 * Narrow the existing sweep snapshot, retaining targets that closed but still block a release or merge wait.
 *
 * A closed target reaches the snapshot through a read by id, which leaves a damaged task out without saying so. So a
 * local target a live task waits on and the snapshot lacks is point-read by `load`: it throws for a damaged task, and a
 * task it does find means the snapshot is incomplete. Only a task that does not exist is skipped.
 */
export async function cardWaits(
  snapshot: {
    readonly views: readonly TaskView[];
    readonly laneSets: LaneSets;
    readonly quarantined: readonly unknown[];
  },
  load: (id: TaskId) => Promise<unknown>,
): Promise<readonly CardWait[]> {
  if (snapshot.quarantined.length > 0) throw new BoardUnavailableError('wait snapshot has quarantined tasks');
  const byId = new Map(snapshot.views.map(card => [JSON.stringify([card.machineId, card.id]), card]));
  const waits: CardWait[] = [];
  for (const card of snapshot.views) {
    if (!isOpenOnBoard(taskCategory(card, snapshot.laneSets), card.dropped !== null)) continue;
    for (const on of card.blockedBy) {
      const machineId = on.machineId ?? card.machineId;
      const target = byId.get(JSON.stringify([machineId, on.id]));
      if (target !== undefined) waits.push({ card, target });
      else if (machineId === card.machineId && (await load(on.id)) !== undefined)
        throw new BoardUnavailableError(`wait snapshot is missing task &${on.id}`);
    }
  }
  return waits;
}
