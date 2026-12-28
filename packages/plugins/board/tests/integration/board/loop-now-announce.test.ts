/**
 * The row a card is announced on when the line of its loop changes: the same write the board's own daemon makes (`BoardService.relane`), on the real
 * store. It moves the change counter, so a reader of the board's changes (the page) reads the card afresh, and it touches nothing else of the task:
 * not its time of last change, its history, its order, its lane or its closing, or every running task would look fresh and none would ever go stale.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

interface Row {
  readonly updated_at: string;
  readonly created_at: string;
  readonly ord_key: number;
  readonly lane: string;
  readonly closed_at: string | null;
  readonly assignee: string | null;
  readonly title: string;
  readonly version: number;
}
const rowOf = async (rig: BoardDbRig, id: string): Promise<Row> => {
  const rows = await rig.db.read<Row>(
    'SELECT updated_at, created_at, ord_key, lane, closed_at, assignee, title, version FROM tasks WHERE id = ?',
    [id],
  );
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  const row = rows.value[0];
  if (row === undefined) throw new Error(`${id} is not stored`);
  return row;
};

describe('announcing a card because the line of its loop changed', () => {
  it('should move the change counter and leave the task as it was', async () => {
    // Arrange
    const rig = await boardDbRig();
    rigs.push(rig);
    const id = 'F1' as TaskId;
    await rig.store.write(id, async () => ({ task: workTask({ stage: 'work' }, { order: 7 }), result: null }));
    const before = await rowOf(rig, 'F1');
    const taskBefore = await rig.store.get(id);
    const counter = await rig.store.version();

    // Act: what the board does for a changed line
    await rig.store.write(id, async current => ({ task: current ?? null, result: current }), undefined, {
      archived: 'maintain',
    });

    // Assert
    const after = await rowOf(rig, 'F1');
    const taskAfter = await rig.store.get(id);
    should(after.version).equal(before.version + 1);
    should(await rig.store.version()).be.above(counter);
    should({ ...after, version: 0 }).deepEqual({ ...before, version: 0 });
    should(taskAfter?.history).deepEqual(taskBefore?.history);
    should(taskAfter?.order).equal(taskBefore?.order);
    should((await rig.store.changesSince(counter, 10)).changed).deepEqual(['F1']);
  });

  it('should leave a task that is gone alone', async () => {
    // Arrange
    const rig = await boardDbRig();
    rigs.push(rig);

    // Act
    const written = await rig.store.write('F9' as TaskId, async current => ({
      task: current ?? null,
      result: current,
    }));

    // Assert
    should(written).be.undefined();
    should(await rig.store.get('F9' as TaskId)).be.undefined();
  });
});
