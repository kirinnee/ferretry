import { describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import { heldByLive, MAX_PAGES } from '../../../daemon/lib/work/held-by-live.ts';
import { NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const named = (id: string, stage: string, assignee: string | null, over: Partial<Task> = {}): Task =>
  ({ ...workTask({ stage } as never, { assignee, ...over }), id }) as Task;

type Page = { readonly cards: readonly Task[]; readonly next: TaskId | null };
const storeOf = (pages: readonly Page[]) => {
  const calls: { readonly ferrets: readonly string[]; readonly after: TaskId | undefined }[] = [];
  return {
    calls,
    store: {
      ferretPage: async (ferrets: readonly string[], page: { readonly after?: TaskId }): Promise<Page> => {
        calls.push({ ferrets, after: page.after });
        return pages[Math.min(calls.length - 1, pages.length - 1)] as Page;
      },
    },
  };
};
const none = new Set<TaskId>();

describe('the tasks a live ferret still holds after the open board dropped them', () => {
  test('keeps every Work task assigned to a live ferret, whatever its stage, and nothing else', async () => {
    const { store } = storeOf([
      {
        cards: [
          named('F1', 'failed', 'a'),
          named('F2', 'superseded', 'a'),
          named('F3', 'work', 'a', { dropped: { reason: 'no', at: NOW } as never }),
          named('F4', 'done', 'a'),
          named('F5', 'failed', 'gone'),
          named('F6', 'failed', null),
          named('F7', 'work', 'a'),
          { ...named('F8', 'work', 'a'), work: undefined } as Task,
          { ...named('F9', 'work', 'a'), work: undefined, dropped: { reason: 'no', at: NOW } as never } as Task,
        ],
        next: null,
      },
    ]);
    const result = await heldByLive(store, new Set(['a']), none);
    // F4 (done) counts: a ferret still running on a finished task is still a running ferret
    expect(result.tasks.map(task => task.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F7']);
    expect(result.truncated).toBe(false);
  });

  test('leaves out a task the open board already holds', async () => {
    const { store } = storeOf([{ cards: [named('F1', 'failed', 'a')], next: null }]);
    const result = await heldByLive(store, new Set(['a']), new Set(['F1' as TaskId]));
    expect(result.tasks).toEqual([]);
  });

  test('reads every page of a ferret, and asks 32 ferrets at a time', async () => {
    const live = new Set(Array.from({ length: 40 }, (_, index) => `f${String(index).padStart(2, '0')}`));
    const { store, calls } = storeOf([
      { cards: [named('F1', 'failed', 'f00')], next: 'F1' as TaskId },
      { cards: [named('F2', 'failed', 'f01')], next: null },
      { cards: [named('F3', 'failed', 'f39')], next: null },
    ]);
    const result = await heldByLive(store, live, none);
    expect(result.tasks.map(task => task.id)).toEqual(['F1', 'F2', 'F3']);
    expect(calls.map(call => [call.ferrets.length, call.after])).toEqual([
      [32, undefined],
      [32, 'F1'],
      [8, undefined],
    ]);
  });

  test('asks nothing when no ferret is live', async () => {
    const { store, calls } = storeOf([{ cards: [], next: null }]);
    expect(await heldByLive(store, new Set(), none)).toEqual({ tasks: [], truncated: false });
    expect(calls).toEqual([]);
  });

  test('stops at the page budget and says it did', async () => {
    const { store, calls } = storeOf([{ cards: [named('F1', 'failed', 'a')], next: 'F1' as TaskId }]);
    const result = await heldByLive(store, new Set(['a']), none);
    expect(result.truncated).toBe(true);
    expect(calls).toHaveLength(MAX_PAGES);
    expect(result.tasks.map(task => task.id)).toEqual(['F1']);
  });
});
