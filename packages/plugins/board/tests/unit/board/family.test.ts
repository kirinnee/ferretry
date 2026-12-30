import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { type Task, TASK_FAMILY_LIMIT, type TaskId } from '../../../contract/index.ts';
import { familyReads } from '../../../daemon/find/index.ts';
import { boardTask, MACHINE, MemoryBoardStore, PROJECT } from '../../support/board.ts';

const under = (id: string) => ({ parent: { machineId: MACHINE, projectId: PROJECT, id } }) as Partial<Task>;
const store = async (tasks: readonly (Partial<Task> & { readonly id: string })[]) => {
  const memory = new MemoryBoardStore();
  for (const each of tasks) {
    const task = boardTask(each as never);
    await memory.write(task.id, async () => ({ task, result: null }));
  }
  return familyReads(memory);
};
const ids = (tasks: readonly Task[]): readonly string[] => tasks.map(({ id }) => id);

describe('a task with all that hangs below it', () => {
  test('gives its parts and theirs, and nothing beside it; a task nobody has is undefined', async () => {
    const reads = await store([
      { id: 'F1' },
      { id: 'F2', ...under('F1') },
      { id: 'F3', ...under('F2') },
      { id: 'F4', ...under('F1') },
      { id: 'F5' },
    ]);
    const family = await reads.family('F1' as TaskId);
    expect(family?.task.id as string).toBe('F1');
    expect(ids(family?.below ?? [])).toEqual(['F2', 'F4', 'F3']);
    expect(family?.cut).toBe(false);
    expect(await reads.family('F9' as TaskId)).toBeUndefined();
  });

  test('says it when the limit left some out', async () => {
    const many = Array.from({ length: TASK_FAMILY_LIMIT + 5 }, (_, index) => ({
      id: `F${String(index + 2)}`,
      ...under('F1'),
    }));
    const family = await (await store([{ id: 'F1' }, ...many])).family('F1' as TaskId);
    expect(family?.cut).toBe(true);
    expect(family?.below).toHaveLength(TASK_FAMILY_LIMIT - 1);
  });
});

test('the tasks some ferrets own or do, each once, over more pages and more names than one read takes', async () => {
  const mine = Array.from({ length: 60 }, (_, index) => ({
    id: `F${String(index + 1)}`,
    owner: 'lead',
    assignee: 'helper',
  }));
  const reads = await store([...mine, { id: 'F61', owner: 'someone' }, { id: 'F62', owner: 'last' }]);
  const names = ['lead', 'helper', ...Array.from({ length: 40 }, (_, index) => `n${String(index)}`), 'last', 'lead'];
  const read = await reads.tasksOf(names as unknown as readonly FerretId[]);
  expect(read.cut).toBe(false);
  expect(read.tasks).toHaveLength(61);
  expect(ids(read.tasks)).toContain('F62');
  expect(await reads.tasksOf([])).toEqual({ tasks: [], cut: false });
});
