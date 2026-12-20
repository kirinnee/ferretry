import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { SweepFence } from '../../daemon/lib/sweep-fence.ts';
import {
  SWEEP_RESTARTS_IN_A_ROW,
  SWEEP_RETRY_AFTER_MS,
  SWEEP_STUCK_MS,
  SWEEP_STUCK_REF,
  SweepWatch,
} from '../../daemon/lib/sweep-watch.ts';
import { WardenSweepLoop, type WardenScheduler } from '../../daemon/lib/runtime.ts';

const never = new Promise<never>(() => undefined);

function world(options: { readonly canFence?: boolean } = {}) {
  let now = 0;
  const state = { armed: true };
  const fence = new SweepFence(() => now);
  const raised: { ref: string; request: MachineRaise }[] = [];
  const resolved: string[] = [];
  const journal: string[] = [];
  const notices: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request) => void raised.push({ ref, request }),
    resolve: async ref => void resolved.push(ref),
  };
  const sweeps = { started: 0, hang: true };
  const scheduler: WardenScheduler = { every: () => () => undefined, after: () => () => undefined, nowMs: () => now };
  const loop = new WardenSweepLoop<string>(
    {
      run: async () => {
        sweeps.started += 1;
        if (sweeps.hang) await never;
        return 'done';
      },
      intervalMs: async () => 60_000,
    },
    scheduler,
    fence,
  );
  const watch = new SweepWatch({
    stuck: quiet => fence.stuck(quiet),
    revoke: runs => (options.canFence === false ? false : fence.revoke(runs)),
    waiting: () => fence.waiting(),
    finished: () => fence.finished(),
    restart: () => loop.restart(),
    notices,
    armed: () => state.armed,
    monotonicMs: () => now,
    journal: type => void journal.push(type),
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  return {
    fence,
    loop,
    watch,
    raised,
    resolved,
    journal,
    sweeps,
    state,
    advance: (ms: number) => {
      now += ms;
    },
    settle,
  };
}

describe('the sweep watch', () => {
  it('should leave a sweep alone that has been quiet for less than two minutes', async () => {
    const w = world();
    void w.loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS - 1);
    await w.watch.look();
    should(w.sweeps.started).equal(1);
    should(w.journal).eql([]);
  });

  it('should fence the old sweep, then start ONE new sweep on a fresh chain, whose acts the old one can no longer match', async () => {
    const w = world();
    void w.loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS);
    w.sweeps.hang = false;
    await w.watch.look();
    await w.settle();
    should(w.sweeps.started).equal(2);
    should(w.journal).eql(['warden.sweep_restarted']);
    should(w.fence.waiting()).equal(1);
    let ran = false;
    await w.loop.exclusive(async () => {
      ran = true;
    });
    // A task asked for after the restart does not wait behind the hung run.
    should(ran).be.true();
  });

  it('should refuse every port for the old run once it is replaced, while the new one runs', async () => {
    const w = world();
    const ports = w.fence.guarded({ act: async () => 'acted' });
    const outcome: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    w.sweeps.hang = false;
    const loop = new WardenSweepLoop<string>(
      {
        run: async () => {
          await ports.act();
          await gate;
          try {
            await ports.act();
            outcome.push('acted again');
          } catch {
            outcome.push('refused');
          }
          return 'x';
        },
        intervalMs: async () => 1,
      },
      { every: () => () => undefined, after: () => () => undefined, nowMs: () => 0 },
      w.fence,
    );
    void loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS);
    should(w.fence.revoke(w.fence.stuck(SWEEP_STUCK_MS))).be.true();
    release();
    await w.settle();
    should(outcome).eql(['refused']);
  });

  it('should do nothing at all while disarmed: no fence, no restart, no notice', async () => {
    const w = world();
    void w.loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS);
    w.state.armed = false;
    await w.watch.look();
    await w.settle();
    should(w.sweeps.started).equal(1);
    should(w.fence.waiting()).equal(0);
    should(w.journal).eql([]);
    should(w.raised).eql([]);
  });

  it('should say nothing once disarmed, even when the sweep cannot be fenced', async () => {
    const w = world({ canFence: false });
    void w.loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS);
    w.state.armed = false;
    await w.watch.look();
    should(w.raised).eql([]);
  });

  it('should not close what it said once disarmed', async () => {
    const w = world({ canFence: false });
    void w.loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS);
    await w.watch.look();
    should(w.raised).have.length(1);
    w.state.armed = false;
    // A sweep finishes: armed, the watch would close what it said; disarmed, it writes nothing.
    await w.fence.run(w.fence.begin('sweep'), async () => 'done');
    await w.watch.look();
    should(w.resolved).eql([]);
    w.state.armed = true;
    await w.watch.look();
    should(w.resolved).eql([SWEEP_STUCK_REF]);
  });

  it('should restart nothing and say so once when the old sweep cannot be fenced', async () => {
    const w = world({ canFence: false });
    void w.loop.run(false);
    await w.settle();
    w.advance(SWEEP_STUCK_MS);
    await w.watch.look();
    await w.watch.look();
    should(w.sweeps.started).equal(1);
    should(w.raised.length).equal(1);
    should(w.raised[0]?.ref).equal(SWEEP_STUCK_REF);
    should(w.raised[0]?.request.why).match(/could not be stopped safely/u);
  });

  it('should stop after three restarts in a row, say so once, and try again thirty minutes later', async () => {
    const w = world();
    void w.loop.run(false);
    await w.settle();
    for (let i = 0; i < SWEEP_RESTARTS_IN_A_ROW; i++) {
      w.advance(SWEEP_STUCK_MS);
      await w.watch.look();
      await w.settle();
    }
    should(w.sweeps.started).equal(1 + SWEEP_RESTARTS_IN_A_ROW);
    w.advance(SWEEP_STUCK_MS);
    await w.watch.look();
    await w.watch.look();
    should(w.sweeps.started).equal(1 + SWEEP_RESTARTS_IN_A_ROW);
    should(w.raised.length).equal(1);
    should(w.raised[0]?.request.why).match(/three times/u);
    w.advance(SWEEP_RETRY_AFTER_MS);
    await w.watch.look();
    await w.settle();
    should(w.sweeps.started).equal(2 + SWEEP_RESTARTS_IN_A_ROW);
    w.advance(SWEEP_STUCK_MS);
    await w.watch.look();
    should(w.raised.length).equal(1);
  });

  it('should forget the count and close the notice once a sweep finishes', async () => {
    const w = world();
    void w.loop.run(false);
    await w.settle();
    for (let i = 0; i < SWEEP_RESTARTS_IN_A_ROW; i++) {
      w.advance(SWEEP_STUCK_MS);
      await w.watch.look();
      await w.settle();
    }
    w.advance(SWEEP_STUCK_MS);
    await w.watch.look();
    should(w.raised.length).equal(1);
    w.sweeps.hang = false;
    w.advance(SWEEP_RETRY_AFTER_MS);
    await w.watch.look();
    await w.settle();
    await w.watch.look();
    should(w.resolved).eql([SWEEP_STUCK_REF]);
  });
});
