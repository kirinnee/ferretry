import { describe, it } from 'bun:test';
import should from 'should';
import {
  WARDEN_BOOT_LOOK_MAX_MS,
  WARDEN_BOOT_LOOK_QUIET_MS,
  WARDEN_TRIGGER_DEBOUNCE_MS,
  WARDEN_TRIGGER_MIN_GAP_MS,
  WardenSweepLoop,
  type WardenScheduler,
  type WardenSweepRunner,
} from '../../daemon/lib/index.ts';

/** A scheduler that never fires on its own: the test decides when a tick happens. */
class ManualScheduler implements WardenScheduler {
  intervals: number[] = [];
  cancels = 0;
  now = 1_000_000;
  readonly delays: number[] = [];
  timerCancels = 0;
  private tick: (() => void) | undefined;
  private pending: (() => void) | undefined;

  after(delayMs: number, action: () => void): () => void {
    this.delays.push(delayMs);
    this.pending = action;
    return () => {
      this.timerCancels += 1;
    };
  }

  nowMs(): number {
    return this.now;
  }

  /** Runs the pending one-shot timer, as the clock reaching it would. */
  elapse(): void {
    const action = this.pending;
    this.pending = undefined;
    action?.();
  }

  every(intervalMs: number, tick: () => void): () => void {
    this.intervals.push(intervalMs);
    this.tick = tick;
    return () => {
      this.cancels += 1;
    };
  }

  fire(): void {
    this.tick?.();
  }
}

/** A runner that records its calls and resolves when the test says so. */
class RecordingRunner implements WardenSweepRunner<string> {
  readonly calls: boolean[] = [];
  readonly order: string[] = [];
  private readonly gates: Array<() => void> = [];

  constructor(
    private readonly interval = 300_000,
    private readonly outcome: (call: number) => Promise<string> = async () => 'swept',
  ) {}

  async run(options: { readonly force: boolean }): Promise<string> {
    const call = this.calls.length;
    this.calls.push(options.force);
    this.order.push(`start:${call}`);
    const result = await this.outcome(call);
    this.order.push(`end:${call}`);
    return result;
  }

  async intervalMs(): Promise<number> {
    return this.interval;
  }

  release(): void {
    this.gates.pop()?.();
  }
}

/** Drain the microtask queue: the boot sweep and every tick are fired rather than
 *  awaited, so a test has to let the chain run before it can assert on it. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe('running a sweep through the loop', () => {
  it('should pass the force flag straight through', async () => {
    // Arrange
    const runner = new RecordingRunner();
    const loop = new WardenSweepLoop(runner, new ManualScheduler());

    // Act
    await loop.run(true);

    // Assert
    should(runner.calls).deepEqual([true]);
  });

  it('should answer with what the sweep returned', async () => {
    // Arrange
    const loop = new WardenSweepLoop(new RecordingRunner(), new ManualScheduler());

    // Act / Assert
    should(await loop.run(false)).equal('swept');
  });

  it('should never overlap two sweeps', async () => {
    // Arrange: the first sweep only finishes after the second has been asked for.
    let releaseFirst: (() => void) | undefined;
    const runner = new RecordingRunner(300_000, async call =>
      call === 0 ? await new Promise<string>(resolve => (releaseFirst = () => resolve('first'))) : 'second',
    );
    const loop = new WardenSweepLoop(runner, new ManualScheduler());

    // Act
    const first = loop.run(false);
    const second = loop.run(true);
    await settle();
    releaseFirst?.();
    await Promise.all([first, second]);

    // Assert: the second sweep did not start until the first had ended.
    should(runner.order).deepEqual(['start:0', 'end:0', 'start:1', 'end:1']);
  });

  it('should still run the next sweep after one failed', async () => {
    // Arrange: chaining only on success would wedge supervision permanently on the first throw.
    const runner = new RecordingRunner(300_000, async call => {
      if (call === 0) throw new Error('the fleet read failed');
      return 'recovered';
    });
    const loop = new WardenSweepLoop(runner, new ManualScheduler());

    // Act
    await loop.run(false).catch(() => undefined);

    // Assert
    should(await loop.run(false)).equal('recovered');
  });

  it('should deliver the failure to the caller who asked for the sweep', async () => {
    // Arrange
    const runner = new RecordingRunner(300_000, async () => {
      throw new Error('the fleet read failed');
    });
    const loop = new WardenSweepLoop(runner, new ManualScheduler());

    // Act / Assert
    await should(loop.run(true)).be.rejectedWith('the fleet read failed');
  });
});

describe('arming the sweep timer', () => {
  it('should schedule on the cadence the runner reports', async () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(90_000), scheduler);

    // Act
    await loop.arm();

    // Assert
    should(scheduler.intervals).deepEqual([90_000]);
  });

  it('should sweep once at boot so the status is not blank for a whole interval', async () => {
    // Arrange
    const runner = new RecordingRunner();
    const loop = new WardenSweepLoop(runner, new ManualScheduler());

    // Act
    await loop.arm();
    await settle();

    // Assert
    should(runner.calls).deepEqual([false]);
  });

  it('should sweep unforced on every tick', async () => {
    // Arrange
    const runner = new RecordingRunner();
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(runner, scheduler);
    await loop.arm();
    await settle();

    // Act
    scheduler.fire();
    await settle();

    // Assert: a timer must never bypass the gates an operator's --spawn bypasses.
    should(runner.calls).deepEqual([false, false]);
  });

  it('should queue at most one unattended sweep behind a slow one, however many ticks and events arrive', async () => {
    // Arrange: the boot sweep runs until the test releases it — the 80-minute sweep of 2026-12-16.
    let releaseFirst: (() => void) | undefined;
    const runner = new RecordingRunner(300_000, async call =>
      call === 0 ? await new Promise<string>(resolve => (releaseFirst = () => resolve('slow'))) : 'swept',
    );
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(runner, scheduler);
    await loop.arm();
    await settle();

    // Act: sixteen intervals and an event sweep pass while it runs; an operator asks for one too.
    for (let tick = 0; tick < 16; tick += 1) scheduler.fire();
    loop.trigger();
    scheduler.elapse();
    const asked = loop.run(true);
    releaseFirst?.();
    await asked;
    await settle();

    // Assert: the slow sweep, ONE unattended sweep for everything that queued behind it, and the operator's own.
    should(runner.calls).deepEqual([false, false, true]);
  });

  it('should queue a fresh unattended sweep once the queued one has started', async () => {
    // Arrange
    const runner = new RecordingRunner();
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(runner, scheduler);
    await loop.arm();
    await settle();

    // Act
    scheduler.fire();
    await settle();
    scheduler.fire();
    await settle();

    // Assert: coalescing only drops a tick that would wait behind one not yet begun.
    should(runner.calls).deepEqual([false, false, false]);
  });

  it('should swallow a periodic failure rather than taking the daemon down', async () => {
    // Arrange
    const runner = new RecordingRunner(300_000, async () => {
      throw new Error('the fleet read failed');
    });
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(runner, scheduler);

    // Act
    await loop.arm();
    scheduler.fire();
    await settle();

    // Assert
    should(runner.calls).have.length(2);
  });

  it('should return a disarm that cancels the timer', async () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);

    // Act
    (await loop.arm())();

    // Assert
    should(scheduler.cancels).equal(1);
  });
});

describe('serializing other state changes with the sweeps', () => {
  it('should run exclusive work only after the sweep already queued', async () => {
    // Arrange
    let releaseFirst: (() => void) | undefined;
    const runner = new RecordingRunner(300_000, async call =>
      call === 0 ? await new Promise<string>(resolve => (releaseFirst = () => resolve('first'))) : 'next',
    );
    const loop = new WardenSweepLoop(runner, new ManualScheduler());

    // Act
    const sweep = loop.run(false);
    const work = loop.exclusive(async () => {
      runner.order.push('work');
      return 7;
    });
    await settle();
    releaseFirst?.();
    const [, answer] = await Promise.all([sweep, work]);

    // Assert
    should(answer).equal(7);
    should(runner.order).deepEqual(['start:0', 'end:0', 'work']);
  });
});

describe('bringing a sweep forward on an event', () => {
  it('should ignore an event before the loop is armed', () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);

    // Act
    const scheduled = loop.trigger();

    // Assert
    should(scheduled).be.false();
    should(scheduler.delays).deepEqual([]);
  });

  it('should sweep once, unforced, after the debounce', async () => {
    // Arrange
    const runner = new RecordingRunner();
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(runner, scheduler);
    await loop.arm();
    await settle();

    // Act
    const scheduled = loop.trigger();
    scheduler.elapse();
    await settle();

    // Assert
    should(scheduled).be.true();
    should(scheduler.delays).deepEqual([WARDEN_TRIGGER_DEBOUNCE_MS]);
    should(runner.calls).deepEqual([false, false]);
  });

  it('should coalesce a burst of events into the one pending sweep', async () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
    await loop.arm();

    // Act
    const first = loop.trigger();
    const second = loop.trigger();

    // Assert
    should([first, second]).deepEqual([true, false]);
    should(scheduler.delays).have.length(1);
  });

  it('should space two event sweeps by the minimum gap', async () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
    await loop.arm();
    loop.trigger();
    scheduler.elapse();
    scheduler.now += 10_000;

    // Act
    loop.trigger();

    // Assert
    should(scheduler.delays).deepEqual([WARDEN_TRIGGER_DEBOUNCE_MS, WARDEN_TRIGGER_MIN_GAP_MS - 10_000]);
  });

  describe('the look after a computer restart handed ferrets over', () => {
    it('should look once, 3 s after the last of 24 hand-overs that came over 3 seconds, and see them all', async () => {
      // Arrange
      const runner = new RecordingRunner();
      const scheduler = new ManualScheduler();
      const loop = new WardenSweepLoop(runner, scheduler);
      await loop.arm();
      await settle();
      const armedCalls = runner.calls.length;

      // Act: a hand-over every 125 ms, 24 of them, then quiet
      for (let handOver = 0; handOver < 24; handOver += 1) {
        loop.triggerAfterBoot();
        scheduler.now += 125;
      }
      scheduler.elapse();
      await settle();

      // Assert: each hand-over moved the one look; exactly one sweep followed
      should(scheduler.delays).have.length(24);
      should(scheduler.delays.every(delay => delay === WARDEN_BOOT_LOOK_QUIET_MS)).be.true();
      should(scheduler.timerCancels).equal(23);
      should(runner.calls).have.length(armedCalls + 1);
    });

    it('should look at 15 s after the first hand-over when they never stop, and take the rest in the next look', async () => {
      // Arrange
      const runner = new RecordingRunner();
      const scheduler = new ManualScheduler();
      const loop = new WardenSweepLoop(runner, scheduler);
      await loop.arm();
      await settle();
      const armedCalls = runner.calls.length;

      // Act: one every 2 s for 14 s, and the look comes at 15 s however many more would follow
      for (let elapsed = 0; elapsed <= 14_000; elapsed += 2_000) {
        loop.triggerAfterBoot();
        scheduler.now += 2_000;
      }
      scheduler.elapse();
      await settle();
      const first = runner.calls.length - armedCalls;
      loop.triggerAfterBoot();

      // Assert: the 8th hand-over (at 14 s) was cut to the 1 s left of the 15 s; the one after the look opens a new window of 3 s
      should(scheduler.delays.slice(0, 8)).deepEqual([3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 1_000]);
      should(scheduler.delays.at(-1)).equal(WARDEN_BOOT_LOOK_QUIET_MS);
      should(first).equal(1);
      should(WARDEN_BOOT_LOOK_MAX_MS).equal(15_000);
    });

    it('should work again for a second restart a minute later', async () => {
      // Arrange
      const scheduler = new ManualScheduler();
      const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
      await loop.arm();
      loop.triggerAfterBoot();
      scheduler.elapse();
      scheduler.now += 60_000;

      // Act
      const again = loop.triggerAfterBoot();

      // Assert
      should(again).be.true();
      should(scheduler.delays).deepEqual([WARDEN_BOOT_LOOK_QUIET_MS, WARDEN_BOOT_LOOK_QUIET_MS]);
    });

    it('should keep the gap of an ordinary event after it, and not use up the gap of one before it', async () => {
      // Arrange: an ordinary event sweep at the start
      const scheduler = new ManualScheduler();
      const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
      await loop.arm();
      loop.trigger();
      scheduler.elapse();
      scheduler.now += 20_000;
      loop.triggerAfterBoot();
      scheduler.elapse();
      scheduler.now += 10_000;

      // Act: an ordinary event 30 s after the ordinary sweep, 10 s after the boot look
      loop.trigger();

      // Assert: it still waits what is left of ITS gap (60 s - 30 s), and the boot look did not move it
      should(scheduler.delays.at(-1)).equal(WARDEN_TRIGGER_MIN_GAP_MS - 30_000);
    });

    it('should not wait the gap of an ordinary event for the boot look, and should be ignored before the loop is armed', async () => {
      // Arrange
      const scheduler = new ManualScheduler();
      const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
      should(loop.triggerAfterBoot()).be.false();
      await loop.arm();
      loop.trigger();
      scheduler.elapse();
      scheduler.now += 1_000;

      // Act: a hand-over 1 s after an ordinary sweep
      loop.triggerAfterBoot();

      // Assert: 3 s, not the 59 s the ordinary gap would have asked for
      should(scheduler.delays.at(-1)).equal(WARDEN_BOOT_LOOK_QUIET_MS);
    });

    it('should drop a look that is waiting when the loop is disarmed', async () => {
      // Arrange
      const scheduler = new ManualScheduler();
      const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
      const disarm = await loop.arm();
      loop.triggerAfterBoot();

      // Act
      disarm();

      // Assert
      should(scheduler.timerCancels).equal(1);
    });
  });

  it('should swallow a failed event sweep', async () => {
    // Arrange
    const runner = new RecordingRunner(300_000, async () => {
      throw new Error('the fleet read failed');
    });
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(runner, scheduler);
    await loop.arm();
    loop.trigger();

    // Act
    scheduler.elapse();
    await settle();

    // Assert
    should(runner.calls).have.length(2);
  });

  it('should cancel a pending event sweep on disarm, and ignore events after it', async () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(), scheduler);
    const disarm = await loop.arm();
    loop.trigger();

    // Act
    disarm();
    const after = loop.trigger();

    // Assert
    should(scheduler.timerCancels).equal(1);
    should(after).be.false();
  });
});

describe('when the next sweep is due', () => {
  it('should be unknown before the timer is armed', () => {
    // Act
    const actual = new WardenSweepLoop(new RecordingRunner(), new ManualScheduler()).nextDueAtMs();

    // Assert
    should(actual).be.undefined();
  });

  it('should be the next tick of the armed cadence', async () => {
    // Arrange
    const scheduler = new ManualScheduler();
    const loop = new WardenSweepLoop(new RecordingRunner(120_000), scheduler);
    await loop.arm();
    const armedAt = scheduler.now;

    // Act
    const right = loop.nextDueAtMs();
    scheduler.now += 250_000;
    const later = loop.nextDueAtMs();

    // Assert
    should(right).equal(armedAt + 120_000);
    should(later).equal(armedAt + 360_000);
  });
});
