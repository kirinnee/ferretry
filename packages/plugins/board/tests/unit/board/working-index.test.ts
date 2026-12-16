import { describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import { effectiveTopicOf } from '../../../daemon/lib/work/view-facts.ts';
import { listedIndex, workingIndex } from '../../../daemon/lib/board/working-index.ts';
import { boardTask, MACHINE } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

/** A store whose only read is `many`, answering from what it holds and recording each batch it was asked for. */
const storeOf = (...held: Task[]) => {
  const asked: (readonly TaskId[])[] = [];
  const store = {
    many: async (ids: readonly TaskId[]): Promise<readonly Task[]> => {
      asked.push(ids);
      return held.filter(task => ids.includes(task.id));
    },
  };
  return { asked, store };
};

describe('listedIndex', () => {
  test('the open board is indexed as listed, with no read', async () => {
    const child = workTask({}, { id: 'F2', parent: { id: 'F1' } });
    const { asked, store } = storeOf();
    const index = await listedIndex({ store, machineId: () => MACHINE }, [child], true);
    expect([index.cards.length, asked.length]).toEqual([1, 0]);
  });

  test('a listed task under an archived two-level parent chain resolves its topic, and the list is not widened', async () => {
    const top = workTask({ topic: TOPIC }, { id: 'F1' });
    const middle = workTask({}, { id: 'F2', parent: { id: 'F1' } });
    const child = workTask({}, { id: 'F3', parent: { id: 'F2' } });
    const { asked, store } = storeOf(top, middle);
    const index = await listedIndex({ store, machineId: () => MACHINE }, [child], false);
    expect(effectiveTopicOf(child, index)).toEqual(TOPIC);
    expect(asked).toEqual([['F2'], ['F1']] as unknown as (readonly TaskId[])[]);
  });

  test('a parent that cannot be read ends the walk with no topic', async () => {
    const orphan = workTask({}, { id: 'F3', parent: { id: 'F9' } });
    const { asked, store } = storeOf();
    const index = await listedIndex({ store, machineId: () => undefined }, [orphan], false);
    expect(effectiveTopicOf(orphan, index)).toBeNull();
    expect(asked.length).toBe(1);
  });

  test('a parent on another machine is not read', async () => {
    const away = boardTask({ id: 'F4', parent: { id: 'F1', machineId: 'machine-2' } });
    const { asked, store } = storeOf();
    await listedIndex({ store, machineId: () => MACHINE }, [away], false);
    expect(asked.length).toBe(0);
  });
});

describe('listedIndex reads what a listed task waits on', () => {
  test('an archived dependency target resolves for the derivation, and only the listed tasks name it', async () => {
    const waiter = boardTask({ id: 'F3', dependsOn: [{ task: { id: 'F2' }, until: 'done-after' }] });
    const target = workTask({ stage: 'done' }, { id: 'F2' });
    const { asked, store } = storeOf(target);
    const index = await listedIndex({ store, machineId: () => MACHINE }, [waiter], false);
    expect(index.get({ id: 'F2' as TaskId })).toBe(target);
    expect(asked).toEqual([['F2']] as unknown as (readonly TaskId[])[]);
  });

  test('a dependency on another machine is not read', async () => {
    const waiter = boardTask({
      id: 'F3',
      dependsOn: [{ task: { id: 'F2', machineId: 'machine-2' }, until: 'done-after' }],
    });
    const { asked, store } = storeOf();
    await listedIndex({ store, machineId: () => MACHINE }, [waiter], false);
    expect(asked.length).toBe(0);
  });
});

describe('workingIndex follows the named card through cards it already holds', () => {
  const dep = (id: string) => [{ task: { id: id as TaskId }, until: 'build-after' }];
  test('a loop through closed tasks is walked even when the first card was on the open board', async () => {
    const open = [boardTask({ id: 'F2', dependsOn: dep('F3') })];
    const closed = [boardTask({ id: 'F3', dependsOn: dep('F4') }), boardTask({ id: 'F4', dependsOn: dep('F1') })];
    const asked: (readonly TaskId[])[] = [];
    const store = {
      read: async () => ({ cards: open, quarantined: [] }),
      neighbourhood: async () => [] as readonly Task[],
      many: async (ids: readonly TaskId[]) => {
        asked.push(ids);
        return closed.filter(task => ids.includes(task.id));
      },
    };
    const index = await workingIndex(store as never, MACHINE, undefined, ['F2' as TaskId]);
    expect(index.cards.map(task => task.id).sort()).toEqual(['F2', 'F3', 'F4']);
    expect(asked).toEqual([['F3'], ['F4'], ['F1']] as unknown as (readonly TaskId[])[]);
  });

  test('the card is read once, and a card that cannot be read ends the walk', async () => {
    const asked: (readonly TaskId[])[] = [];
    const store = {
      read: async () => ({ cards: [], quarantined: [] }),
      neighbourhood: async () => [boardTask({ id: 'F1', parent: { id: 'F2' } })],
      many: async (ids: readonly TaskId[]) => {
        asked.push(ids);
        return [];
      },
    };
    const index = await workingIndex(store as never, MACHINE, 'F1' as TaskId, ['F1', 'F1'] as TaskId[], false);
    expect(index.cards.map(task => task.id)).toEqual(['F1']);
    expect(asked).toEqual([['F2']] as unknown as (readonly TaskId[])[]);
  });
});
