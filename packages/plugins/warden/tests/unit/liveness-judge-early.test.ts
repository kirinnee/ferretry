import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LivenessSample,
  type LivenessTarget,
  type StuckVerdict,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';

/**
 * THE MODEL STEP ASKS AFTER TWO QUIET MINUTES: a ferret that did work this turn and went quiet is asked about when it has been
 * quiet for 120 s with mixed signals (not only at the nudge, five minutes in). stuck = nudge at once; working = left alone 15 min,
 * then 30, 60 .. four hours, ended by a new turn or a sign of life; unsure = asked again after five minutes. Without a model
 * nothing changes against today, and time that counts for no verdict counts for no question.
 */
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const LOOK_S = 15;
const LOOK_MS = LOOK_S * 1000;

const target = (overrides: Partial<LivenessTarget> = {}): LivenessTarget => ({
  id: 's1',
  status: 'running',
  turn: 1,
  mode: 'auto',
  waiting: false,
  ...overrides,
});

interface Run {
  readonly events: string[];
  /** The look (index) each question was asked on. */
  readonly asked: number[];
}

/** A ferret that ran a command for `workLooks` looks and then went silent, looked at every 15 s (judging unit 30). */
async function run(options: {
  readonly judge?: (look: number) => StuckVerdict;
  readonly workLooks?: number;
  readonly looks?: number;
  readonly targets?: readonly LivenessTarget[];
  readonly lifeSignAt?: number;
  readonly nudgeAllowed?: boolean;
  readonly ownerHold?: () => string | undefined;
}): Promise<Run> {
  let now = NOW;
  let look = 0;
  const asked: number[] = [];
  const workLooks = options.workLooks ?? 6;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => options.targets ?? [target()],
      sample: async (): Promise<LivenessSample> => ({
        paneHash: 'same',
        transcriptHash: look === options.lifeSignAt ? 'grew' : 'same',
        subprocessAlive: look < workLooks,
      }),
      nowMs: () => now,
      ...(options.ownerHold === undefined ? {} : { ownerHold: async () => options.ownerHold?.() }),
      ...(options.judge === undefined
        ? {}
        : {
            judge: async () => {
              asked.push(look);
              return (options.judge as (look: number) => StuckVerdict)(look);
            },
          }),
    },
    LOOK_S,
    30,
  );
  monitor.arm();
  const events: string[] = [];
  for (; look <= (options.looks ?? 120); look += 1) {
    events.push(
      ...(await monitor.tick({ nudgeAllowed: options.nudgeAllowed ?? true })).map(event => `${look}:${event.kind}`),
    );
    now += LOOK_MS;
  }
  return { events, asked };
}

/** Looks in a quiet minute. */
const MINUTE = 4;

describe('the model step, asked after two quiet minutes', () => {
  it('asks the first look the quiet reaches 120 s with the work counters moved, and a stuck answer nudges at once', async () => {
    const plain = await run({});
    const judged = await run({ judge: () => 'stuck' });
    should(plain.events[0]).equal('20:nudge');
    should(judged.asked).deepEqual([10]);
    should(judged.events).deepEqual(['10:nudge', plain.events[1] as string]);
  });

  it('nudges a ferret whose work counters never moved at five minutes as today, and never asks', async () => {
    const plain = await run({ workLooks: 0 });
    const judged = await run({ workLooks: 0, judge: () => 'stuck' });
    should(judged.asked).deepEqual([]);
    should(judged.events).deepEqual(plain.events);
  });

  it('changes nothing without a model to ask', async () => {
    const plain = await run({});
    const withoutModel = await run({});
    should(withoutModel.events).deepEqual(plain.events);
    should(plain.events.map(event => event.split(':')[1])).deepEqual(['nudge', 'frozen']);
  });

  it('asks nothing when the Warden may not nudge (there would be nothing to do with the answer)', async () => {
    const judged = await run({ judge: () => 'stuck', nudgeAllowed: false });
    should(judged.asked).deepEqual([]);
    should(judged.events.map(event => event.split(':')[1])).deepEqual(['frozen']);
  });
});

describe('a working answer leaves the ferret alone longer each time', () => {
  it('asks again after 15 minutes, then 30, then 60, then 120, with no nudge and nothing frozen', async () => {
    const judged = await run({ judge: () => 'working', looks: 4 * (5 + 15 + 30 + 60 + 120) });
    const gaps = judged.asked.slice(1).map((look, index) => (look - (judged.asked[index] as number)) / MINUTE);
    should(gaps).deepEqual([15, 30, 60, 120]);
    should(judged.events).deepEqual([]);
  });

  it('stops growing at four hours', async () => {
    const judged = await run({ judge: () => 'working', looks: 4 * 60 * 17 });
    const gaps = judged.asked.slice(1).map((look, index) => (look - (judged.asked[index] as number)) / MINUTE);
    should(gaps).deepEqual([15, 30, 60, 120, 240, 240, 240]);
  });

  it('starts at 15 minutes again after a sign of life and a new silence', async () => {
    const judged = await run({ judge: () => 'working', lifeSignAt: 4 * 50, looks: 4 * 150 });
    const afterLife = judged.asked.filter(look => look > 4 * 50);
    should(judged.asked[0]).equal(10);
    should((afterLife[1] as number) - (afterLife[0] as number)).equal(15 * MINUTE);
    should((afterLife[0] as number) - 4 * 50).be.below(4 * 5);
  });

  it('starts at 15 minutes again on a new turn', async () => {
    let turn = 1;
    const fleet = [target()];
    let now = NOW;
    let look = 0;
    const asked: number[] = [];
    const monitor = new WardenLivenessMonitor(
      {
        targets: async () => [{ ...fleet[0], turn } as LivenessTarget],
        sample: async (): Promise<LivenessSample> => ({
          paneHash: 'same',
          transcriptHash: 'same',
          subprocessAlive: look % (4 * 100) < 6,
        }),
        nowMs: () => now,
        judge: async () => {
          asked.push(look);
          return 'working';
        },
      },
      LOOK_S,
      30,
    );
    monitor.arm();
    for (; look <= 4 * 200; look += 1) {
      if (look === 4 * 100) turn = 2;
      await monitor.tick({ nudgeAllowed: true });
      now += LOOK_MS;
    }
    const second = asked.filter(item => item >= 4 * 100);
    should((second[1] as number) - (second[0] as number)).equal(15 * MINUTE);
  });
});

describe('an unsure answer', () => {
  it('is asked again after five minutes, and the frozen verdict still comes where the reflex puts it', async () => {
    const plain = await run({});
    const judged = await run({ judge: () => 'unsure' });
    const gaps = judged.asked.slice(1).map((look, index) => (look - (judged.asked[index] as number)) / MINUTE);
    should(gaps.every(gap => gap === 5)).equal(true);
    should(judged.events.map(event => event.split(':')[1])).deepEqual(['frozen']);
    should(judged.events[0]).equal(plain.events[1]);
  });

  it('is asked again at once after a failed call is no answer: a throw reads as unsure', async () => {
    const judged = await run({
      judge: () => {
        throw new Error('the model is down');
      },
    });
    should(judged.asked.length).be.above(1);
    should(judged.events.map(event => event.split(':')[1])).deepEqual(['frozen']);
  });
});

describe('no model answered', () => {
  it('does not ask every look: an unavailable model is tried again after five minutes, and the reflex goes on as before', async () => {
    const plain = await run({});
    const judged = await run({ judge: () => 'unavailable' });
    const gaps = judged.asked.slice(1).map((look, index) => (look - (judged.asked[index] as number)) / MINUTE);
    should(gaps.every(gap => gap >= 5)).equal(true);
    should(judged.events.map(event => event.split(':')[1])).deepEqual(['frozen']);
    should(judged.events[0]).equal(plain.events[1]);
  });
});

describe('time that counts for no verdict counts for no question', () => {
  it('asks nothing of a declared wait, a ferret whose turn is over, or one on long work it declared', async () => {
    const until = new Date(NOW + 4 * 3_600_000).toISOString();
    for (const held of [
      target({ waiting: true }),
      target({ turnState: 'your-turn' }),
      target({ workingUntil: until }),
    ]) {
      const judged = await run({ judge: () => 'stuck', targets: [held], looks: 4 * 60 });
      should(judged.asked).deepEqual([]);
      should(judged.events).deepEqual([]);
    }
  });

  it('asks nothing of a ferret the owner drives and never nudges it: it is only seen, so no frozen mark is a message', async () => {
    const judged = await run({ judge: () => 'stuck', targets: [target({ mode: 'interactive' })], looks: 4 * 60 });
    should(judged.asked).deepEqual([]);
    should(judged.events.filter(event => !event.endsWith(':frozen'))).deepEqual([]);
  });

  it('asks nothing while the owner holds the ferret, and asks once the hold is over', async () => {
    // Before the nudge is due (look 20) only the quiet question can be asked; the nudge itself is today's, hold or not.
    const held = await run({ judge: () => 'working', ownerHold: () => 'held', looks: 19 });
    const released = await run({ judge: () => 'working', ownerHold: () => undefined, looks: 19 });
    should(held.asked).deepEqual([]);
    should(released.asked).deepEqual([10]);
  });

  it('asks nothing of a ferret that has been seen for less than the grace after its start', async () => {
    const judged = await run({ judge: () => 'stuck', workLooks: 0, looks: 4 * 4 });
    should(judged.asked).deepEqual([]);
  });
});
