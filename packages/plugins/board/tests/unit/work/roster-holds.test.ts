import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { rosterHolds } from '../../../daemon/lib/work/roster-holds.ts';
import { workTask } from '../../support/work.ts';

const named = (id: string, assignee: string | null, over: Partial<Task> = {}): Task =>
  ({ ...workTask({ stage: 'work' } as never, { assignee, ...over }), id }) as Task;

const storeOf = (held: readonly Task[]) => {
  const asked: (readonly string[])[] = [];
  return {
    asked,
    store: {
      workHeldBy: async (ferrets: readonly string[]): Promise<readonly Task[]> => {
        asked.push(ferrets);
        return held;
      },
    },
  };
};

describe('the live ferrets the open board does not show', () => {
  test('asks the store only for live ferrets with no open Work task, and answers what it found', async () => {
    const { store, asked } = storeOf([named('F9', 'b'), named('F8', 'c')]);

    const found = await rosterHolds(store, new Set(['a', 'b', 'c']), [named('F1', 'a')]);

    expect(asked).toEqual([['b', 'c']]);
    expect(found.map(task => task.id)).toEqual(['F9', 'F8']);
  });

  test('does not ask when every live ferret is shown, or when nobody is live', async () => {
    const { store, asked } = storeOf([]);

    expect(await rosterHolds(store, new Set(['a']), [named('F1', 'a')])).toEqual([]);
    expect(await rosterHolds(store, new Set(), [])).toEqual([]);
    expect(asked).toEqual([]);
  });

  test('ignores a legacy task (no work block) when deciding who is shown', async () => {
    const legacy = { ...named('F1', 'a'), work: undefined } as Task;
    const { store, asked } = storeOf([named('F9', 'a')]);

    const found = await rosterHolds(store, new Set(['a']), [legacy]);

    expect(asked).toEqual([['a']]);
    expect(found.map(task => task.id)).toEqual(['F9']);
  });

  test('never lets a task of a ferret that is not live, or one already shown, count', async () => {
    const { store } = storeOf([named('F7', 'gone'), named('F6', 'a'), named('F5', null), named('F4', 'b')]);

    const found = await rosterHolds(store, new Set(['a', 'b']), [named('F1', 'a')]);

    expect(found.map(task => task.id)).toEqual(['F4']);
  });

  test('lets the store refuse: a roster that cannot be read whole is no roster', async () => {
    const store = {
      workHeldBy: async (): Promise<readonly Task[]> => {
        throw new Error('the board is unavailable');
      },
    };

    await expect(rosterHolds(store, new Set(['a']), [])).rejects.toThrow('unavailable');
  });
});
