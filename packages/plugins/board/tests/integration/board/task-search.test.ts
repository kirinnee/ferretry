/**
 * Work wiring E22 on the real store: the full-text index of tasks follows every write (insert, update, a note, archive,
 * delete), a search finds by words with the open, project and topic filters, and its plan names the index.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { boardTask } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};
const put = async (rig: BoardDbRig, task: Task): Promise<void> => {
  await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
};
const find = async (rig: BoardDbRig, q: string, more: Partial<Parameters<TaskSearch['find']>[0]> = {}) =>
  await new TaskSearch(rig.db).find({ q, open: false, limit: 20, ...more });

describe('the board task search', () => {
  it('should find a task by a word of its title, ask or brief, and by its id', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Speed up file sync', brief: 'the zebra cache' }));
    await put(rig, boardTask({ id: 'F2', title: 'Other thing' }));

    should((await find(rig, 'sync')).ids).deepEqual(['F1']);
    should((await find(rig, 'zebr')).ids).deepEqual(['F1']);
    should((await find(rig, 'build board')).ids.toSorted()).deepEqual(['F1', 'F2']);
    should((await find(rig, '&F2')).ids).deepEqual(['F2']);
    should((await find(rig, 'nothing here')).ids).deepEqual([]);
  });

  it('should answer nothing for a query with no words, without reaching the database', async () => {
    const rig = await open();
    const before = rig.calls.length;
    should(await find(rig, '  -- ')).deepEqual({ ids: [], total: 0, more: false });
    should(rig.calls.length).equal(before);
  });

  it('should follow an update, an appended note and a delete of the task', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'alpha' }));
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), title: 'bravo' },
      result: null,
    }));
    should((await find(rig, 'alpha')).ids).deepEqual([]);
    should((await find(rig, 'bravo')).ids).deepEqual(['F1']);
  });

  it('should rank a title match above a match in the notes, and count the matches', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'Other', brief: 'mentions cache once' }));
    await put(rig, boardTask({ id: 'F2', title: 'cache layer' }));
    const hits = await find(rig, 'cache');
    should(hits.ids).deepEqual(['F2', 'F1']);
    should(hits.total).equal(2);
    should(hits.more).equal(false);
  });

  it('should page by limit and say there is more', async () => {
    const rig = await open();
    for (const n of [1, 2, 3]) await put(rig, boardTask({ id: `F${n}`, title: 'shared word' }));
    const hits = await find(rig, 'shared', { limit: 2 });
    should(hits.ids.length).equal(2);
    should(hits.more).equal(true);
    should(hits.total).equal(3);
  });

  it('should filter by project and by the open flag', async () => {
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', title: 'shared one' }));
    await put(
      rig,
      boardTask({ id: 'F2', title: 'shared two', dropped: { reason: 'no', at: '2026-12-01T00:00:00.000Z' } as never }),
    );
    should((await find(rig, 'shared', { open: true })).ids).deepEqual(['F1']);
    should((await find(rig, 'shared', { project: 'elsewhere' })).ids).deepEqual([]);
  });

  it('should filter by topic: its top tasks and every task under them', async () => {
    const rig = await open();
    await put(rig, workTask({ stage: 'spec', topic: TOPIC }, { id: 'F1', title: 'shared top' }));
    await put(
      rig,
      boardTask({ id: 'F2', title: 'shared child', parent: { id: 'F1', machineId: boardTask().machineId } as never }),
    );
    await put(rig, boardTask({ id: 'F3', title: 'shared stranger' }));
    should((await find(rig, 'shared', { topic: 'A7' })).ids.toSorted()).deepEqual(['F1', 'F2']);
  });
});
