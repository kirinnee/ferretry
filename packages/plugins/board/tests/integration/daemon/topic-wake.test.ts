import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { LoopsWatchStartedV1 } from '@ferretry/plugin-loops/contract';
import type { TaskId } from '../../../contract/index.ts';
import { workTask } from '../../support/work.ts';
import { boot } from './harness.ts';

/**
 * A watch that starts (`loops.v1.watch-started`, Loops) brings the topic of its card back through Asks' `touchTopic`, by the ask id of
 * the topic its TOP task names: whatever lane the card is in, and without ever failing because Asks could not be reached.
 */
const spying =
  (touched: string[], failing = false) =>
  (view: AsksApiV2) =>
    new Proxy(view, {
      get: (target, name) => {
        if (name === 'touchTopic')
          return async (topic: string) => {
            touched.push(topic);
            if (failing) throw new Error('asks is away');
          };
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });

const seed = async (
  world: Awaited<ReturnType<typeof boot>>,
  id: string,
  topic?: { ferret: string; id: string },
  parent?: string,
) =>
  await world.store.write(id as TaskId, async () => ({
    task: {
      ...workTask({ stage: 'work', ...(topic === undefined ? {} : { topic }) }),
      id: id as TaskId,
      ...(parent === undefined ? {} : { parent: { id: parent } }),
    } as never,
    result: null,
  }));

describe('a watch that starts wakes the topic of its card', () => {
  test('a card under a topic’s tree touches the topic once, by its ask id', async () => {
    const touched: string[] = [];
    const world = await boot({ through: spying(touched) });
    await seed(world, 'F1', { ferret: 'lead', id: 'A7' });
    await seed(world, 'F2', undefined, 'F1');
    world.host.emit(LoopsWatchStartedV1, { task: 'F2' as TaskId });
    await world.host.settle();
    expect(touched).toEqual(['A7']);
    await world.host.stop();
  });

  test('a card on no topic, or one that is not stored, touches nothing', async () => {
    const touched: string[] = [];
    const world = await boot({ through: spying(touched) });
    await seed(world, 'F1');
    world.host.emit(LoopsWatchStartedV1, { task: 'F1' as TaskId });
    world.host.emit(LoopsWatchStartedV1, { task: 'F404' as TaskId });
    await world.host.settle();
    expect(touched).toEqual([]);
    await world.host.stop();
  });

  test('an Asks that cannot be reached is told in a log line and fails nothing', async () => {
    const touched: string[] = [];
    const world = await boot({ through: spying(touched, true) });
    await seed(world, 'F1', { ferret: 'lead', id: 'A7' });
    world.host.emit(LoopsWatchStartedV1, { task: 'F1' as TaskId });
    await world.host.settle();
    expect(touched).toEqual(['A7']);
    expect(world.host.logs.some(line => line.message.includes('could not wake'))).toBe(true);
    await world.host.stop();
  });

  test('an Asks build without topics has nothing to touch, and nothing fails', async () => {
    const world = await boot();
    await seed(world, 'F1', { ferret: 'lead', id: 'A7' });
    world.host.emit(LoopsWatchStartedV1, { task: 'F1' as TaskId });
    await world.host.settle();
    expect(world.host.logs.some(line => line.level === 'error')).toBe(false);
    await world.host.stop();
  });
});
