import { describe, it } from 'bun:test';
import should from 'should';
import feature from '../../daemon/features/220-sweep-watch.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
import { SweepPulse } from '../../daemon/lib/sweep-watch.ts';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

function world() {
  let now = 0;
  const pulse = new SweepPulse(() => now);
  const writes: string[] = [];
  const held: { release?: () => void; gate?: Promise<void> } = {};
  let tick: (() => void) | undefined;
  let cancels = 0;
  const context = {
    kernel: {
      clock: {
        every: (_interval: number, callback: () => void) => {
          tick = callback;
          return () => {
            cancels += 1;
          };
        },
        after: () => () => undefined,
        nowMs: () => now,
      },
      log: { warn: () => undefined },
    },
    pulse,
    machineNotices: {
      raiseOnce: async () => {
        writes.push('raise');
        await held.gate;
      },
      resolveEpisodes: async () => void writes.push('resolve'),
    },
    late: {},
  } as unknown as WardenContext;
  const contribution = feature.register(context);
  const stop = { value: false };
  const armed = contribution.arm!(() => stop.value);
  return {
    pulse,
    writes,
    held,
    stop,
    armed,
    cancels: () => cancels,
    tick: () => tick!(),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the sweep watch feature', () => {
  it('should look one at a time: a tick while the last look still runs is skipped', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(6 * 60_000);
    w.held.gate = new Promise<void>(resolve => {
      w.held.release = resolve;
    });
    w.tick();
    await flush();
    w.tick();
    w.tick();
    await flush();
    should(w.writes).eql(['raise']);
    w.held.release!();
    await flush();
    w.pulse.end(true);
    w.tick();
    await flush();
    should(w.writes).eql(['raise', 'resolve']);
  });

  it('should not look at all once disarmed, and cancel its timer', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(6 * 60_000);
    w.stop.value = true;
    w.tick();
    await flush();
    should(w.writes).eql([]);
    w.armed.stopTick?.();
    should(w.cancels()).equal(1);
  });
});
