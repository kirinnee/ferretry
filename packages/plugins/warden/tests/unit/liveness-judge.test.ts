import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LivenessSample,
  type LivenessTarget,
  type StuckVerdict,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-07-31T12:00:00.000Z');
const TICK_MS = 30_000;
/** The reflex nudges after five minutes of silence: ten ticks. */
const NUDGE_TICKS = 10;

const target = (overrides: Partial<LivenessTarget> = {}): LivenessTarget => ({
  id: 's1',
  status: 'running',
  turn: 1,
  mode: 'auto',
  waiting: false,
  ...overrides,
});

interface Run {
  /** `tick:kind` for every event the monitor reported. */
  readonly events: string[];
  /** The tick each question was asked on. */
  readonly asked: number[];
}

/**
 * A monitor over a ferret that ran a command for `workTicks` ticks (a work counter moved) and then went silent, ticked
 * every 30 s for `ticks`. `judge` answers the model step; `undefined` leaves the step absent, as before this change.
 */
async function run(options: {
  readonly judge?: (tick: number) => StuckVerdict | Promise<StuckVerdict>;
  readonly workTicks?: number;
  readonly ticks?: number;
  readonly targets?: readonly LivenessTarget[];
  /** A tick on which the transcript grows (a strong life-sign). */
  readonly lifeSignAt?: number;
}): Promise<Run> {
  let now = NOW;
  let tick = 0;
  const asked: number[] = [];
  const workTicks = options.workTicks ?? 3;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => options.targets ?? [target()],
      sample: async (): Promise<LivenessSample> => ({
        paneHash: 'same',
        transcriptHash: tick === options.lifeSignAt ? 'grew' : 'same',
        subprocessAlive: tick < workTicks,
      }),
      nowMs: () => now,
      ...(options.judge === undefined
        ? {}
        : {
            judge: async () => {
              asked.push(tick);
              return await (options.judge as (tick: number) => StuckVerdict | Promise<StuckVerdict>)(tick);
            },
          }),
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  const events: string[] = [];
  for (; tick <= (options.ticks ?? 60); tick += 1) {
    events.push(...(await monitor.tick({ nudgeAllowed: true })).map(event => `${tick}:${event.kind}`));
    now += TICK_MS;
  }
  return { events, asked };
}

const kinds = (events: readonly string[]): string[] => events.map(event => event.split(':')[1] ?? '');

describe('the model step of the stuck ladder', () => {
  it('should leave a ferret that never showed any work to the plain reflex and ask nothing', async () => {
    // Act
    const plain = await run({ workTicks: 0 });
    const judged = await run({ workTicks: 0, judge: () => 'working' });

    // Assert
    should(kinds(plain.events)).deepEqual(['nudge', 'frozen']);
    should(judged.events).deepEqual(plain.events);
    should(judged.asked).deepEqual([]);
  });

  it('should nudge at once when the model says stuck, asking once, two quiet minutes in (not at the five minutes), and freeze as the reflex would', async () => {
    // Arrange
    const plain = await run({});

    // Act
    const judged = await run({ judge: () => 'stuck' });

    // Assert: the first look the command no longer runs (tick 5, 150 s) is the one asked; the plain reflex nudges at tick 13.
    should(judged.asked).deepEqual([5]);
    should(judged.events).deepEqual(['5:nudge', plain.events[1] as string]);
    should(plain.events[0]).equal('10:nudge');
  });

  it('should leave a mixed ferret alone on working: no nudge, nothing frozen, and not asked again within a nudge interval', async () => {
    // Act
    const judged = await run({ judge: () => 'working' });

    // Assert
    should(judged.events).deepEqual([]);
    should(judged.asked.length).be.aboveOrEqual(2);
    for (let index = 1; index < judged.asked.length; index += 1)
      should((judged.asked[index] as number) - (judged.asked[index - 1] as number)).be.aboveOrEqual(NUDGE_TICKS);
  });

  it('should not nudge on unsure but still report frozen at the plain reflex tick, asking no faster than a nudge interval', async () => {
    // Arrange
    const plain = await run({});

    // Act
    const judged = await run({ judge: () => 'unsure' });

    // Assert
    should(kinds(judged.events)).deepEqual(['frozen']);
    should(judged.events[0]).equal(plain.events[1]);
    should(judged.asked.length).be.aboveOrEqual(2);
    for (let index = 1; index < judged.asked.length; index += 1)
      should((judged.asked[index] as number) - (judged.asked[index - 1] as number)).be.aboveOrEqual(NUDGE_TICKS);
  });

  it('should not nudge on a failed model call but still report frozen at the plain reflex tick', async () => {
    // Arrange
    const plain = await run({});

    // Act
    const judged = await run({
      judge: () => {
        throw new Error('the model is down');
      },
    });

    // Assert
    should(kinds(judged.events)).deepEqual(['frozen']);
    should(judged.events[0]).equal(plain.events[1]);
    should(judged.asked.length).be.aboveOrEqual(2);
    for (let index = 1; index < judged.asked.length; index += 1)
      should((judged.asked[index] as number) - (judged.asked[index - 1] as number)).be.aboveOrEqual(NUDGE_TICKS);
  });

  it('should hold again, reporting nothing, when a later answer is working after an unsure one', async () => {
    // Act
    const judged = await run({ judge: tick => (tick < 15 ? 'unsure' : 'working') });

    // Assert
    should(judged.events).deepEqual([]);
  });

  it('should nudge when a later answer is stuck', async () => {
    // Act
    const judged = await run({ judge: tick => (tick < 25 ? 'working' : 'stuck') });

    // Assert
    should(kinds(judged.events)[0]).equal('nudge');
    should(Number(judged.events[0]?.split(':')[0])).be.aboveOrEqual(25);
  });

  it('should act only on frozen when there is no model to ask (no Jev key): no nudge on a guess', async () => {
    // Arrange
    const plain = await run({});

    // Act
    const judged = await run({ judge: () => 'unavailable' });

    // Assert
    should(kinds(judged.events)).deepEqual(['frozen']);
    should(judged.events[0]).equal(plain.events[1]);
  });

  it('should ask again at once when a life-sign ended the episode and the ferret falls quiet anew', async () => {
    // Act
    const judged = await run({ judge: () => 'working', lifeSignAt: 20, ticks: 45 });

    // Assert: the first question, then — a fresh episode from tick 20 — a second ten ticks of silence later.
    should(judged.asked.length).be.aboveOrEqual(2);
    should(judged.asked.some(tick => tick > 20 && tick <= 20 + NUDGE_TICKS + 1)).equal(true);
  });

  it('should never judge or nudge a ferret the owner stopped', async () => {
    // Act
    const judged = await run({ judge: () => 'stuck', targets: [target({ status: 'stopped' })] });

    // Assert
    should(judged.events).deepEqual([]);
    should(judged.asked).deepEqual([]);
  });
});
