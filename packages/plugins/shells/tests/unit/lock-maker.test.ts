import { describe, expect, test } from 'bun:test';
import type { ConfigStateChange } from '@ferretry/kernel/contract';
import { lockMaker } from '../../daemon/lib/lock-maker.ts';
import type { LockRefresh } from '../../daemon/lib/service.ts';

/** A clock that only counts: nothing runs until the test fires a timer. */
function rig(answers: Record<string, LockRefresh[]>, names: string[] = Object.keys(answers)) {
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  const asked: string[] = [];
  const listeners: ((change: ConfigStateChange) => void)[] = [];
  const warned: unknown[] = [];
  const gaveUp: string[] = [];
  let stopped = 0;
  let running = 0;
  let overlapped = false;
  const maker = lockMaker({
    config: {
      collection: () => new Map(names.map(name => [name, {}])) as never,
      watchState: (_def, listener) => {
        listeners.push(listener);
        return () => {
          stopped += 1;
        };
      },
    },
    clock: {
      after: (ms, fn) => {
        const timer = { ms: Number(ms), fn, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
    service: {
      gaveUp: name => void gaveUp.push(name),
      refreshLock: async name => {
        running += 1;
        if (running > 1) overlapped = true;
        asked.push(name);
        await Bun.sleep(1);
        running -= 1;
        const next = answers[name]?.shift();
        if (next === undefined) throw new Error('unexpected ask');
        return next;
      },
    },
    log: { warn: (...args: unknown[]) => void warned.push(args) },
  });
  const live = () => timers.filter(timer => !timer.cancelled);
  return {
    maker,
    timers,
    live,
    asked,
    listeners,
    warned,
    gaveUp,
    stopped: () => stopped,
    overlapped: () => overlapped,
  };
}
const MIN = 60_000;
const healing: LockRefresh = { kind: 'behind', reason: 'failed', heals: true };

describe('the lock-maker', () => {
  test('a change of a shell file asks for that shell, and a change with no name asks nothing', async () => {
    const r = rig({ web: [{ kind: 'made' }] });
    r.maker.start();
    r.listeners[0]?.({ state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(5);
    expect(r.asked).toEqual([]);
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(10);
    expect(r.asked).toEqual(['web']);
    expect(r.live().map(timer => timer.ms)).toEqual([15_000]); // only the boot look
  });

  test('a failure that can heal is tried again after 10 s, 30 s, 1, 5 and 15 minutes, then every 15', async () => {
    const r = rig({ web: [healing, healing, healing, healing, healing, healing, healing, { kind: 'made' }] });
    r.maker.start();
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    const seen: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      await Bun.sleep(10);
      const next = r.live().find(timer => timer.ms !== 15_000);
      seen.push(next?.ms ?? -1);
      next?.fn();
      if (next !== undefined) next.cancelled = true;
    }
    await Bun.sleep(10);
    expect(seen).toEqual([10_000, 30_000, MIN, 5 * MIN, 15 * MIN, 15 * MIN, 15 * MIN]);
    expect(r.live().filter(timer => timer.ms !== 15_000)).toEqual([]); // made: nothing more is tried
  });

  test('a build that failed is tried at 10 s, 30 s, 1, 5 and 15 minutes and then NOT again until the file changes (or the next boot)', async () => {
    const broken: LockRefresh = { kind: 'behind', reason: 'cannot-build', heals: true };
    const r = rig({ web: [broken, broken, broken, broken, broken, broken, broken, { kind: 'made' }] });
    r.maker.start();
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    const seen: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      await Bun.sleep(10);
      const next = r.live().find(timer => timer.ms !== 15_000);
      seen.push(next?.ms ?? -1);
      next?.fn();
    }
    await Bun.sleep(10);
    expect(seen).toEqual([10_000, 30_000, MIN, 5 * MIN, 15 * MIN]);
    expect(r.live().filter(timer => timer.ms !== 15_000)).toEqual([]); // the sixth failure is the last try
    expect(r.asked).toHaveLength(6);
    expect(r.gaveUp).toEqual(['web']); // the service is told ONCE that nothing will try again by itself
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'y' } as ConfigStateChange); // the file changed: tried again, with the count reset
    await Bun.sleep(10);
    expect(r.asked).toHaveLength(7);
    expect(r.gaveUp).toEqual(['web']); // the changed file made nothing new to say
    expect(
      r
        .live()
        .filter(timer => timer.ms !== 15_000)
        .map(timer => timer.ms),
    ).toEqual([10_000]);
  });

  test('a reason that waits for a person, or for nix, is not tried again by itself', async () => {
    const r = rig({
      a: [{ kind: 'behind', reason: 'waits-for-you', heals: false }],
      b: [{ kind: 'behind', reason: 'no-nix', heals: false }],
    });
    r.maker.start();
    for (const name of ['a', 'b']) r.listeners[0]?.({ name, state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(15);
    expect(r.live().map(timer => timer.ms)).toEqual([15_000]);
  });

  test('a result thrown away (the file or the lock moved meanwhile) is looked at anew, up to three looks, then a timer', async () => {
    const changed: LockRefresh = { kind: 'changed' };
    const again = rig({ web: [changed, changed, { kind: 'made' }] });
    again.maker.start();
    again.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(20);
    expect(again.asked).toEqual(['web', 'web', 'web']);
    expect(again.live().map(timer => timer.ms)).toEqual([15_000]);
    const tired = rig({ web: [changed, changed, changed] });
    tired.maker.start();
    tired.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(20);
    expect(tired.live().map(timer => timer.ms)).toEqual([15_000, 10_000]);
  });

  test('one shell is never worked on twice at once, and a throw is logged by name and tried again', async () => {
    const r = rig({ web: [{ kind: 'made' }, { kind: 'made' }] });
    r.maker.start();
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'y' } as ConfigStateChange);
    await Bun.sleep(20);
    expect(r.asked).toEqual(['web', 'web']);
    expect(r.overlapped()).toBe(false);
    const broken = rig({ web: [] });
    broken.maker.start();
    broken.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(10);
    expect(JSON.stringify(broken.warned)).toContain('web');
    expect(broken.live().map(timer => timer.ms)).toEqual([15_000, 10_000]);
  });

  test('every failed try is logged with the shell, the closed reason and the seconds to the next try, and nothing else', async () => {
    const broken: LockRefresh = { kind: 'behind', reason: 'cannot-build', heals: true };
    const r = rig({ web: [broken, healing, { kind: 'made' }] });
    r.maker.start();
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    for (let round = 0; round < 2; round += 1) {
      await Bun.sleep(10);
      const next = r.live().find(timer => timer.ms !== 15_000);
      next?.fn();
      if (next !== undefined) next.cancelled = true;
    }
    await Bun.sleep(10);
    expect(r.warned).toEqual([
      [
        'a shell lock could not be made yet and is tried again',
        { shell: 'web', reason: 'cannot-build', tryAgainInSeconds: 10 },
      ],
      [
        'a shell lock could not be made yet and is tried again',
        { shell: 'web', reason: 'failed', tryAgainInSeconds: 30 },
      ],
    ]);
  });

  test('a little after the daemon listens every shell is looked at, one after the other', async () => {
    const r = rig({ a: [{ kind: 'current' }], b: [{ kind: 'made' }], c: [{ kind: 'current' }] });
    r.maker.start();
    expect(r.asked).toEqual([]);
    r.timers[0]?.fn();
    await Bun.sleep(30);
    expect(r.asked).toEqual(['a', 'b', 'c']);
    expect(r.overlapped()).toBe(false);
  });

  test('stopping ends the watch and every timer, and nothing is asked after it', async () => {
    const r = rig({ web: [healing, { kind: 'made' }] });
    const stop = r.maker.start();
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'x' } as ConfigStateChange);
    await Bun.sleep(10);
    expect(r.live().length).toBe(2);
    stop();
    expect(r.stopped()).toBe(1);
    expect(r.live()).toEqual([]);
    r.listeners[0]?.({ name: 'web', state: 'valid', etag: 'y' } as ConfigStateChange);
    await Bun.sleep(10);
    expect(r.asked).toEqual(['web']);
    await r.maker.sweep();
    expect(r.asked).toEqual(['web']);
  });
});
