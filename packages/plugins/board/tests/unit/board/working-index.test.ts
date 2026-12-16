import { describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import { effectiveTopicOf } from '../../../daemon/lib/work/view-facts.ts';
import { listedIndex } from '../../../daemon/lib/board/working-index.ts';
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
