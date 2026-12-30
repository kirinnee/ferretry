/**
 * What hangs below a task and what some ferrets held, ARCHIVED and DROPPED ones included (`gone`), on the real store: a task is archived
 * seven days after it closed and a ferret's own sub-task with its ferret, and what adds up the work of an old task must still find them.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { requestDigest, SELF_CALLER } from '@ferretry/kernel/worker-db';
import type { Task, TaskId } from '../../../contract/index.ts';
import { familyReads } from '../../../daemon/find/index.ts';
import { boardTask, MACHINE } from '../../support/board.ts';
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
