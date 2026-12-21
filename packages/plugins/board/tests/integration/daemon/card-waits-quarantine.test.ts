import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { cardWaits } from '../../../daemon/lib/board/card-waits.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/errors.ts';
import { BoardService } from '../../../daemon/lib/board/service.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { world } from '../../unit/board/support.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

describe('the card-wait read over a damaged target', () => {
  it('should refuse when a closed target a live card still waits on cannot be read, and answer again once repaired', async () => {
    // Arrange: F1 waits for a custom release of the closed F2, which only a point read (`many`) reaches.
    const rig = await boardDbRig();
    rigs.push(rig);
    const target = boardTask({ id: 'F2', owner: 'blocker', laneId: 'closed' });
    const source = boardTask({ owner: 'waiter', dependsOn: [{ task: { id: 'F2' }, until: 'custom', since: NOW }] });
    for (const task of [target, source]) await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
    const service = new BoardService({ ...world(), store: rig.store });
    const load = (id: TaskId) => rig.store.get(id);
    const read = async () => await cardWaits(await service.sweepBoard(), load);
    should(await read()).have.length(1);
    const stored = await rig.db.read<{ body: string }>("SELECT body FROM tasks WHERE id = 'F2'");
    const body = stored.ok ? (stored.value[0]?.body ?? '') : '';
    const rewrite = async (requestId: string, next: string) =>
      await rig.db.mutate({
        request: { caller: 'test', requestId, digest: requestId, result: 'null' },
        statements: [{ sql: "UPDATE tasks SET body = ? WHERE id = 'F2'", params: [next], expectChanges: 1 }],
      });
    await rewrite('break', '{ not json');

    // Act
    const error = await read().catch((thrown: unknown) => thrown);
    await rewrite('repair', body);

    // Assert
    should(error).be.instanceOf(BoardUnavailableError);
    should(rig.warnings.join(' ')).match(/board task F2 is quarantined/);
    should(await read()).have.length(1);
  });
});
