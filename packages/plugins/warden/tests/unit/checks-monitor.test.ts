import { describe, it } from 'bun:test';
import should from 'should';
import { type LivenessTarget, WardenLivenessMonitor } from '../../daemon/lib/liveness-monitor.ts';
import type { LivenessSample } from '../../daemon/lib/liveness.ts';
import { GRACE_AFTER_COMPACTION_SECONDS, GRACE_AFTER_LAUNCH_SECONDS } from '../../daemon/lib/checks.ts';

const NOW = Date.parse('2026-12-19T20:00:00.000Z');
const TICK_MS = 30_000;

const target = (overrides: Partial<LivenessTarget> = {}): LivenessTarget => ({
  id: 's1',
  status: 'running',
  turn: 1,
  mode: 'auto',
  waiting: false,
  ...overrides,
});

/** A monitor over a fleet and a transcript the test controls, on a clock it moves. */
function subject(options: { targets?: () => readonly LivenessTarget[] } = {}) {
  let now = NOW;
  let transcript = 't0';
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => options.targets?.() ?? [target()],
      sample: async (): Promise<LivenessSample> => ({ paneHash: 'same', transcriptHash: transcript }),
      nowMs: () => now,
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  return {
    monitor,
    /** One tick, then the clock moves on; the kinds it found. */
    step: async (grew = false) => {
      if (grew) transcript = `t${now}`;
      const kinds = (await monitor.tick({ nudgeAllowed: true })).map(event => event.kind);
      now += TICK_MS;
      return kinds;
    },
  };
}

describe('the monitor learns each ferret’s own pace', () => {
  it('should hang a slow thinker at three of its own gaps, later than the fixed default', async () => {
    // Arrange: the transcript grows every 16 ticks (8 minutes): six signs, five gaps — enough to be believed.
    const { monitor, step } = subject();
    for (let tick = 0; tick <= 96; tick += 1) await step(tick % 16 === 0);
    should(monitor.checks('s1').progress.hungAfterSeconds).equal(1440);

    // Act: then total silence.
    const events: string[] = [];
    for (let tick = 97; tick <= 160; tick += 1) events.push(...(await step()).map(kind => `${tick}:${kind}`));

    // Assert: nudged on the quiet minutes as before, frozen only at 24 minutes without a sign (tick 144, believed on 145), never at the default 15.
    should(events).deepEqual(['106:nudge', '145:frozen']);
  });

  it('should keep the fixed settings for a ferret whose pace is not learned', async () => {
    // Arrange / Act
    const { monitor, step } = subject();
    const events: string[] = [];
    for (let tick = 0; tick <= 42; tick += 1) events.push(...(await step()).map(kind => `${tick}:${kind}`));

    // Assert
    should(events).deepEqual(['10:nudge', '31:frozen']);
    should(monitor.checks('s1').progress.hungAfterSeconds).be.undefined();
  });
});

describe('the grace window of the started check', () => {
  it('should not nudge a ferret inside its grace after a launch, and nudge it once the window is over', async () => {
    // Arrange: a ferret whose own nudge time (60 s) is shorter than the grace.
    const { monitor, step } = subject({ targets: () => [target({ nudgeAfterSeconds: 60 })] });
    monitor.launched('s1');
    const events: string[] = [];

    // Act
    for (let tick = 0; tick <= 8; tick += 1) events.push(...(await step()).map(kind => `${tick}:${kind}`));

    // Assert
    should(events).deepEqual([`${GRACE_AFTER_LAUNCH_SECONDS / 30}:nudge`]);
  });

  it('should open a window after a compaction, in which the ferret is quiet on purpose and is not ready', async () => {
    // Arrange
    const { monitor, step } = subject({ targets: () => [target({ nudgeAfterSeconds: 60 })] });
    for (let tick = 0; tick < 3; tick += 1) await step();
    should(monitor.isCompacting('s1')).be.false();

    // Act
    monitor.compacted('s1');
    const events: string[] = [];
    for (let tick = 3; tick <= 12; tick += 1) events.push(...(await step()).map(kind => `${tick}:${kind}`));

    // Assert: the clocks started again at tick 3, and nothing happened inside the two minutes (4 ticks) that followed.
    should(events[0]).equal(`${3 + GRACE_AFTER_COMPACTION_SECONDS / 30}:nudge`);
  });

  it('should answer the three checks of a ferret together, and report a compaction as not ready until it ends', async () => {
    // Arrange
    const { monitor, step } = subject();
    monitor.launched('s1');
    await step(true);
    await step(true);

    // Act / Assert: inside the launch window.
    should(monitor.checks('s1').started.state).equal('grace');
    should(monitor.checks('s1').ready).deepEqual({ ready: true });

    // A compaction under way.
    monitor.compacted('s1');
    should(monitor.isCompacting('s1')).be.true();
    should(monitor.checks('s1').ready).deepEqual({ ready: false, reason: 'it is compacting its conversation' });
    should(monitor.checks('s1', { dialog: {} }).ready.ready).be.false();

    // Long after both windows: started, and ready again.
    for (let tick = 0; tick < 12; tick += 1) await step();
    should(monitor.isCompacting('s1')).be.false();
    should(monitor.checks('s1').started).deepEqual({ state: 'started' });
    should(monitor.checks('s1').ready).deepEqual({ ready: true });
    should(monitor.checks('nobody').started).deepEqual({ state: 'not-started' });
  });
});
