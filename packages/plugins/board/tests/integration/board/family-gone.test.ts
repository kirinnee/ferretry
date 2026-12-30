/**
 * What hangs below a task and what some ferrets held, ARCHIVED and DROPPED ones included (`gone`), on the real store: a task is archived
 * seven days after it closed and a ferret's own sub-task with its ferret, and what adds up the work of an old task must still find them.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
import type { BoardProjectId, Task, TaskId } from '../../../contract/index.ts';
import { familyReads } from '../../../daemon/find/index.ts';
import { boardTask, MACHINE, PROJECT } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

let rig: BoardDbRig;
afterEach(async () => await rig.dispose());

const day = (n: number): string => `2026-10-${String(n).padStart(2, '0')}T10:00:00.000Z`;
const run = async (key: string, sql: string, ...params: unknown[]): Promise<void> => {
  const done = await rig.db.mutate({
    request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
    statements: [{ sql, params }],
  });
  if (!done.ok) throw new Error(JSON.stringify(done.error));
};
interface Put extends Partial<Task> {
  readonly id: TaskId;
  readonly closed?: number;
  readonly archived?: number;
}
const put = async ({ closed, archived, ...task }: Put): Promise<void> => {
  await rig.store.write(task.id, async () => ({ task: boardTask(task), result: null }));
  const at = (n: number | undefined): string | null => (n === undefined ? null : day(n));
  await run(task.id, 'UPDATE tasks SET closed_at = ?, archived_at = ? WHERE id = ?', at(closed), at(archived), task.id);
};
const id = (text: string): TaskId => text as TaskId;
const under = (parent: string) => ({ parent: { machineId: MACHINE, id: id(parent) } }) as Partial<Task>;
const ids = (tasks: readonly Task[]): readonly string[] => tasks.map(task => task.id).sort();
const BUILDER = 'mfer0002-00000002' as FerretId;
const dropped = { dropped: { at: day(4), reason: 'not needed' } } as unknown as Partial<Task>;

describe('what is no longer on the board', () => {
  test('the finished tasks of a project are found by when they ended, archived or not, and never a dropped or an own one', async () => {
    rig = await boardDbRig();
    const done = { laneId: 'done', visibility: 'public' } as Partial<Task>;
    await put({ id: id('F1'), ...done, closed: 25 });
    await put({ id: id('F2'), ...done, closed: 12, archived: 19 });
    await put({ id: id('F3'), ...done, closed: 5, archived: 12 });
    await put({ id: id('F4'), ...done, ...dropped, closed: 12, archived: 19 });
    await put({ id: id('F5'), ...done, visibility: 'private', closed: 12, archived: 19 });
    await put({ id: id('F6'), ...done, laneId: 'doing' });
    await put({ id: id('F7'), ...done, projectId: 'unfiled' as BoardProjectId, closed: 12 });
    await put({ id: id('F8'), ...done, ...under('F1'), closed: 12 });
    const since = async (from: number) => {
      const read = await familyReads(rig.store).doneSince(PROJECT as BoardProjectId, Date.parse(day(from)));
      return { ids: read.tasks.map(task => task.id as string), cut: read.cut };
    };
    expect(await since(10)).toEqual({ ids: ['F1', 'F2'], cut: false });
    expect(await since(1)).toEqual({ ids: ['F1', 'F2', 'F3'], cut: false });
    const more = Array.from({ length: 60 }, (_, index) => id(`F${String(index + 100)}`));
    for (const [index, each] of more.entries())
      await put({ id: each, ...done, closed: 12, ...(index % 2 === 0 ? { archived: 19 } : {}) });
    const all = await since(10);
    expect(new Set(all.ids).size).toBe(62);
    expect(all.ids).toHaveLength(62);
  });

  test('one whose history was deleted is not left out in silence: it is counted as one that cannot be read', async () => {
    rig = await boardDbRig();
    const done = { laneId: 'done', visibility: 'public', assignee: BUILDER, createdAt: day(1) } as Partial<Task>;
    await put({ id: id('F1'), ...done, closed: 12 });
    await put({ id: id('F2'), ...done, closed: 12, archived: 19 });
    await put({ id: id('F3'), ...done, ...under('F1'), closed: 12, archived: 19 });
    await run('purge', "DELETE FROM card_events WHERE card_id IN ('F2', 'F3')");
    const reads = familyReads(rig.store);
    const project = PROJECT as BoardProjectId;
    expect(await reads.doneSince(project, Date.parse(day(10)))).toMatchObject({ tasks: [{ id: 'F1' }], unread: 1 });
    expect(await reads.family(id('F1'), { gone: true })).toMatchObject({ below: [], unread: 1 });
    expect(await reads.family(id('F1'))).not.toHaveProperty('unread');
    const gone = { from: Date.parse(day(4)), to: Date.parse(day(28)) };
    expect(await reads.tasksOf([BUILDER], { gone })).toMatchObject({ tasks: [{ id: 'F1' }], unread: 2 });
  });

  test('a family has its archived and dropped parts only for who asks for them, and what hangs below an archived one', async () => {
    rig = await boardDbRig();
    await put({ id: id('F1'), createdAt: day(1) as never });
    await put({ id: id('F2'), createdAt: day(1) as never, ...under('F1') });
    await put({ id: id('F3'), createdAt: day(1) as never, ...under('F1'), closed: 3, archived: 10 });
    await put({ id: id('F4'), createdAt: day(1) as never, ...under('F3'), closed: 3, archived: 10 });
    await put({ id: id('F5'), createdAt: day(1) as never, ...under('F1'), ...dropped, closed: 4 });
    const reads = familyReads(rig.store);
    expect(ids((await reads.family(id('F1')))?.below ?? [])).toEqual(['F2']);
    expect(ids((await reads.family(id('F1'), { gone: true }))?.below ?? [])).toEqual(['F2', 'F3', 'F4', 'F5']);
  });

  test('a ferret’s archived tasks are those that were on the board in the window, owned or held, over more than one page', async () => {
    rig = await boardDbRig();
    const mine = { assignee: BUILDER } as Partial<Task>;
    await put({ id: id('F1'), createdAt: day(1) as never, ...mine });
    await put({ id: id('F2'), createdAt: day(1) as never, ...mine, closed: 5, archived: 12 });
    await put({ id: id('F3'), createdAt: day(1) as never, owner: BUILDER as never, closed: 5, archived: 12 });
    await put({ id: id('F4'), createdAt: day(1) as never, ...mine, closed: 2, archived: 3 });
    await put({ id: id('F5'), createdAt: day(20) as never, ...mine, closed: 21, archived: 28 });
    await put({
      id: id('F6'),
      createdAt: day(1) as never,
      assignee: 'mfer0009-00000009' as never,
      closed: 5,
      archived: 12,
    });
    const reads = familyReads(rig.store);
    const gone = { from: Date.parse(day(4)), to: Date.parse(day(9)) };
    expect(ids((await reads.tasksOf([BUILDER])).tasks)).toEqual(['F1']);
    expect(ids((await reads.tasksOf([BUILDER], { gone })).tasks)).toEqual(['F1', 'F2', 'F3']);
    const more = Array.from({ length: 60 }, (_, index) => id(`F${String(index + 100)}`));
    for (const each of more) await put({ id: each, createdAt: day(1) as never, ...mine, closed: 5, archived: 12 });
    const all = await reads.tasksOf([BUILDER], { gone });
    expect(all.tasks).toHaveLength(63);
    expect(all.cut).toBe(false);
  });
});
