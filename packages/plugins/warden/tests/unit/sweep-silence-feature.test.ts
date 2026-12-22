import { describe, it } from 'bun:test';
import should from 'should';
import feature from '../../daemon/features/225-sweep-silence.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
import { SweepPulse } from '../../daemon/lib/sweep-watch.ts';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const MIN = 60_000;

function world(
  options: { loop?: boolean; holdOnly?: boolean; delay?: boolean; interval?: () => Promise<number> } = {},
) {
  let now = 0;
  const pulse = new SweepPulse(() => now);
  const writes: string[] = [];
  let tick: (() => void) | undefined;
  let cancels = 0;
  const late = { service: { intervalMs: options.interval ?? (async () => MIN) } };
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
      state: {},
      ...(options.loop === false
        ? {}
        : {
            loop: {
              ...(options.holdOnly === true ? {} : { blockedMs: () => 0 }),
              machineHold: () => ({ reason: options.delay === true ? 'delay' : 'healthy' }),
            },
          }),
    },
    pulse,
    // The watch builds its own notices on the agenda: the fake hands back the recorder whatever listed store it is given.
    agenda: {
      machineNotices: () => ({
        raiseOrUpdate: async (ref: string) => void writes.push(`raise ${ref}`),
        resolve: async (ref: string) => void writes.push(`resolve ${ref}`),
      }),
    },
    late,
  } as unknown as WardenContext;
  const contribution = feature.register(context);
  const stop = { value: false };
  const armed = contribution.arm!(() => stop.value);
  return {
    pulse,
    writes,
    stop,
    armed,
    late,
    contribution,
    cancels: () => cancels,
    tick: () => tick!(),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the sweep silence feature', () => {
  it('should bind its watch for the status and serve the read through its port', async () => {
    const w = world();
    should(w.late).have.property('selfWatch');
    const port = w.contribution.port as { selfWatch(): Promise<unknown> };
    should(await port.selfWatch()).eql({ armed: false, state: 'ok' });
  });

  it('should raise ONE notice for a silent sweep, one look at a time, and not once disarmed', async () => {
    const w = world();
    w.pulse.armed();
    w.advance(4 * MIN);
    w.tick();
    w.tick();
    await flush();
    should(w.writes).eql(['raise warden:sweep-silent']);
    w.tick();
    await flush();
    should(w.writes).eql(['raise warden:sweep-silent']);
    w.stop.value = true;
    w.tick();
    await flush();
    should(w.writes).eql(['raise warden:sweep-silent']);
    w.armed.stopTick?.();
    should(w.cancels()).equal(1);
  });

  it('should read the interval from the settings when the timer never armed', async () => {
    const w = world({ interval: async () => 15 * MIN });
    w.pulse.armed();
    w.advance(10 * MIN);
    w.tick();
    await flush();
    should(w.writes).eql([]);
  });

  it('should raise nothing while the machine hold says the daemon is late', async () => {
    const w = world({ delay: true });
    w.pulse.armed();
    w.advance(30 * MIN);
    w.tick();
    await flush();
    should(w.writes).eql([]);
  });

  it('should work on a host that has no loop port at all', async () => {
    const w = world({ loop: false });
    w.pulse.armed();
    w.advance(4 * MIN);
    w.tick();
    await flush();
    should(w.writes).eql(['raise warden:sweep-silent']);
  });

  it('should read no blocked time, rather than fail, from a loop port that only publishes the machine hold', async () => {
    const w = world({ holdOnly: true });
    w.pulse.armed();
    w.advance(4 * MIN);
    w.tick();
    await flush();
    should(w.writes).eql(['raise warden:sweep-silent']);
  });
});
