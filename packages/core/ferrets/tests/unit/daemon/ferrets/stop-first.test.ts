import { describe, expect, test } from 'bun:test';
import { type FerretId, PERSON_ORIGIN, type RunnerDelivery } from '../../../../contract/index.ts';
import { IDS, world } from '../../../support/daemon/deliver-turns-world.ts';
import { additivesFixture } from './additives-fixture.ts';

/** A ferret that runs, with a pane that shows no prompt until `ready` is called (a typing waits for one). */
async function waiting() {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const seam = (await f.service.harness(f.id))!;
  const looks: { readonly ready: () => void; readonly delivery: RunnerDelivery }[] = [];
  /** What reached the pane, and how each look ended. */
  const typed: string[] = [];
  const ended: string[] = [];
  const looking = Promise.withResolvers<void>();
  f.runner.deliver = async (_handle, delivery) => {
    const prompt = Promise.withResolvers<void>();
    looks.push({ ready: prompt.resolve, delivery });
    looking.resolve();
    await prompt.promise;
    try {
      await delivery.beforeWrite?.();
    } catch (error) {
      ended.push((error as Error).name);
      throw error;
    }
    typed.push(delivery.text);
    return 'turn-started';
  };
  return { ...f, seam, looks, typed, ended, looking: looking.promise };
}
const OFF = { ok: false, error: { refused: 'not_ready', why: 'exited' } } as const;

describe('a stop never waits behind a typing that has not begun', () => {
  test('the stop is done though the pane never shows a prompt; nothing is typed, then or later', async () => {
    const f = await waiting();
    const sent = f.service.exclusive(f.id, async () => await f.seam.deliver({ text: 'a note' }));
    await f.looking;
    await f.service.stop(f.id, 'now');
    expect(f.registry.get(f.id)?.state).toBe('stopped');
    expect(await sent).toEqual(OFF);
    // The look that was left behind finds a prompt after all: its first key is refused.
    f.looks[0]!.ready();
    await Bun.sleep(0);
    expect(f.typed).toEqual([]);
    expect(f.ended).toEqual(['CalledOffByStop']);
  });

  test('typings that stand in the queue before the stop do not start either', async () => {
    const f = await waiting();
    const sends = ['one', 'two', 'three'].map(text =>
      f.service.exclusive(f.id, async () => await f.seam.deliver({ text })),
    );
    const queued = f.service.exclusive(f.id, async () => await f.seam.queue('four'));
    await f.looking;
    await f.service.stop(f.id, 'now');
    expect(await Promise.all([...sends, queued])).toEqual([OFF, OFF, OFF, OFF]);
    expect(f.looks.map(look => look.delivery.text)).toEqual(['one']);
    expect(f.typed).toEqual([]);
  });

  test('a typing that has begun is finished first: the message is whole, then the ferret stops', async () => {
    const f = await waiting();
    const step = Promise.withResolvers<void>();
    const begun = Promise.withResolvers<void>();
    const beforeWrite = async () => {
      begun.resolve();
      await step.promise;
    };
    const sent = f.service.exclusive(f.id, async () => await f.seam.deliver({ text: 'whole', beforeWrite }));
    await f.looking;
    f.looks[0]!.ready();
    await begun.promise;
    const stopped = f.service.stop(f.id, 'now');
    await Bun.sleep(5);
    expect(f.registry.get(f.id)?.state).not.toBe('stopped');
    step.resolve();
    expect(await sent).toEqual({ ok: true, value: 'turn-started' });
    expect(f.typed).toEqual(['whole']);
    await stopped;
    expect(f.registry.get(f.id)?.state).toBe('stopped');
  });

  test('a stop that failed leaves the ferret as it was: the next message is typed', async () => {
    const f = await waiting();
    const stop = f.harness.stop.bind(f.harness);
    f.harness.stop = async () => {
      throw new Error('the terminal did not end');
    };
    await expect(f.service.stop(f.id, 'now')).rejects.toThrow('the terminal did not end');
    f.harness.stop = stop;
    const sent = f.seam.deliver({ text: 'after it' });
    await f.looking;
    f.looks[0]!.ready();
    expect(await sent).toEqual({ ok: true, value: 'turn-started' });
    expect(f.typed).toEqual(['after it']);
  });

  test('two stops at once: the typing stays off until both are over', async () => {
    const f = await waiting();
    const gate = Promise.withResolvers<void>();
    const stop = f.harness.stop.bind(f.harness);
    f.harness.stop = async (...args) => {
      await gate.promise;
      return await stop(...args);
    };
    const stops = [f.service.stop(f.id, 'now'), f.service.stop(f.id, 'now')];
    expect(await f.seam.deliver({ text: 'between' })).toEqual(OFF);
    gate.resolve();
    await Promise.all(stops);
    expect(f.looks).toEqual([]);
  });

  test('a message that started the ferret again and waits for its first screen is called off too, and says so', async () => {
    const w = await world();
    const id = IDS[0] as FerretId;
    expect((await w.service.start({ folder: '/work', by: 'owner', prompt: 'the task' }, PERSON_ORIGIN)).ok).toBe(true);
    await w.service.stop(id, 'now');
    const before = w.runner.deliveries.length;
    const looking = Promise.withResolvers<void>();
    w.runner.deliver = async () => {
      looking.resolve();
      return await new Promise<never>(() => {});
    };
    const carried: string[] = [];
    const resumed = w.service.resume(id, 'go on', {
      origin: PERSON_ORIGIN,
      onCarried: typed => void carried.push(typed.text),
    });
    await looking.promise;
    await w.service.stop(id, 'now');
    expect(await resumed).toMatchObject({
      ok: false,
      error: {
        reason: 'it was stopped or restarted before this message was typed, so nothing was typed; send it again',
      },
    });
    expect(w.registry.get(id)?.state).toBe('stopped');
    expect(carried).toEqual([]);
    expect(w.runner.deliveries).toHaveLength(before);
  });
});
