import { describe, expect, test } from 'bun:test';
import type { Task, TaskEvent, TaskId } from '../../../contract/index.ts';
import { TaskTakes } from '../../../daemon/lib/notices/task-takes.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask } from '../../support/board.ts';

const NOW = Date.parse('2026-10-30T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const said = (seq: number, minutes: number, by: string): TaskEvent =>
  ({ seq, at: ago(minutes), actor: { kind: 'ferret', name: by, ferret: by }, type: 'note', text: 'I have it' }) as never;
const made = { seq: 1, at: ago(600), actor: { kind: 'owner' }, type: 'created', laneId: 'doing' } as never;
const task = (id: string, over: Partial<Task> = {}, ...events: readonly TaskEvent[]): Task =>
  boardTask({ id, laneId: 'doing', history: [made, ...events], ...over });

const nova = { kind: 'ferret', ferret: 'nova' } as never;
const rig = (tasks: readonly Task[], refuse?: Error) => {
  const notes: unknown[] = [];
  const takes = new TaskTakes({
    get: async id => tasks.find(each => each.id === id),
    note: async (id, text, caller) => {
      if (refuse !== undefined) throw refuse;
      notes.push([id, text, caller]);
    },
    nowMs: () => NOW,
  });
  return { notes, take: async (...ids: string[]) => await takes.take(ids as TaskId[], nova), takes };
};

describe('fy notice take, of a task', () => {
  test('writes the word of the ferret into the story of each task, once', async () => {
    const { take, notes } = rig([task('F1'), task('F2')]);
    expect(await take('F1', 'F2', 'F1')).toEqual([
      { id: 'F1', is: 'taken' },
      { id: 'F2', is: 'taken' },
    ]);
    expect(notes).toEqual([
      ['F1', 'I have it', nova],
      ['F2', 'I have it', nova],
    ]);
  });

  test('said twice in a row it is one take; said by another ferret, or later, it is a new one', async () => {
    const { take, notes } = rig([
      task('F1', {}, said(2, 5, 'nova')),
      task('F2', {}, said(2, 5, 'mara')),
      task('F3', {}, said(2, 11, 'nova')),
    ]);
    expect((await take('F1', 'F2', 'F3')).map(({ is }) => is)).toEqual(['taken', 'taken', 'taken']);
    expect(notes).toEqual([
      ['F2', 'I have it', nova],
      ['F3', 'I have it', nova],
    ]);
  });

  test('says of a task that is over that it is, and of one that is not there or not its own that it does not know it', async () => {
    const dropped = task('F1', { dropped: { reason: 'no', at: ago(5) } as never });
    expect(await rig([dropped]).take('F1', 'F9')).toEqual([
      { id: 'F1', is: 'over' },
      { id: 'F9', is: 'unknown' },
    ]);
    expect(await rig([task('F1')], new BoardError('forbidden', 'not yours')).take('F1')).toEqual([
      { id: 'F1', is: 'unknown' },
    ]);
  });

  test('a write that fails for any other reason is no answer', async () => {
    await expect(rig([task('F1')], new Error('the disk is full')).take('F1')).rejects.toThrow('the disk is full');
  });

  test('is a word of a ferret, never of a person', async () => {
    const { takes, notes } = rig([task('F1')]);
    await expect(takes.take(['F1' as TaskId], { kind: 'owner' } as never)).rejects.toThrow('a ferret says that');
    expect(notes).toEqual([]);
  });
});
