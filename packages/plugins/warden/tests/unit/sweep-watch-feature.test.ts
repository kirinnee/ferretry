import { describe, it } from 'bun:test';
import should from 'should';
import feature from '../../daemon/features/220-sweep-watch.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
import { SweepFence } from '../../daemon/lib/sweep-fence.ts';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

/** A fence whose stuck sweep takes a moment to be revoked, so a look can be held in flight and counted. */
function world() {
  let now = 0;
  const fence = new SweepFence(() => now);
  const restarts = { count: 0 };
  const held: { release?: () => void; gate?: Promise<void> } = {};
  let tick: (() => void) | undefined;
  const context = {
    host: { monotonicMs: () => now },
    kernel: {
      clock: {
        every: (_interval: number, callback: () => void) => {
          tick = callback;
          return () => undefined;
        },
      },
      log: { warn: () => undefined },
    },
    fence: new Proxy(fence, {
      get: (target, key) => {
        if (key === 'stuck')
          return (quiet: number) => {
            looks.count += 1;
            return target.stuck(quiet);
          };
        if (key === 'finished')
          return () => {
            return target.finished();
          };
        const member: unknown = Reflect.get(target, key, target);
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }),
    machineNotices: {
      raiseOrUpdate: async () => {
        await held.gate;
      },
      resolve: async () => undefined,
    },
    late: {
      loop: {
        restart: () => {
          restarts.count += 1;
        },
      },
    },
  } as unknown as WardenContext;
  const looks = { count: 0 };
  const contribution = feature.register(context);
  const stop = { value: false };
  contribution.arm!(() => stop.value);
  return {
    fence,
    restarts,
    looks,
    held,
    stop,
    tick: () => tick!(),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the sweep watch feature', () => {
  it('should look one at a time: a tick while the last look still runs is skipped', async () => {
    const w = world();
    // A run that cannot be fenced (already settled) makes the watch say so, and that raise is held in flight.
    const run = w.fence.begin('sweep');
    w.advance(3 * 60_000);
    run.settled = true;
    w.held.gate = new Promise<void>(resolve => {
      w.held.release = resolve;
    });
    w.tick();
    await flush();
    const looks = w.looks.count;
    w.tick();
    w.tick();
    await flush();
    should(w.looks.count).equal(looks);
    w.held.release!();
    await flush();
    w.tick();
    await flush();
    should(w.looks.count).be.above(looks);
  });

  it('should not look at all once disarmed', async () => {
    const w = world();
    w.stop.value = true;
    w.tick();
    await flush();
    should(w.looks.count).equal(0);
  });
});
