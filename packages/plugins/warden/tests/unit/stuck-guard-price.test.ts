import { describe, expect, it } from 'bun:test';
import feature from '../../daemon/features/060-stuck-ladder.feature.ts';
import { CallBudget, WardenDecisions } from '../../daemon/lib/decisions.ts';
import { SpendStop, type SpendStopDay } from '../../daemon/lib/spend-stop.ts';
import { STUCK_QUESTION, type StuckLook, stuckSnapshot, WardenStuckAsker } from '../../daemon/lib/index.ts';
import { enabled, harness, NOW, session, triageable } from './sweep-harness.ts';

/**
 * What a call to Jev costs, through the feature's REAL wiring (060-stuck-ladder): the guard it builds is the one the stuck question
 * and the sweep both call, so the price in `warden.yaml` must reach it. A hand-made guard would pass even with the price thrown away.
 */

type Reply = { readonly kind: 'completion'; readonly payload: unknown } | { readonly kind: 'timeout' };

const look: StuckLook = {
  sessionId: 's1',
  assessment: { verdict: 'nudge', quietSeconds: 330, strongQuietSeconds: 330 },
  ledger: {},
  nowMs: NOW,
  pane: 'building…',
};

const answers = { [STUCK_QUESTION.id]: { choice: 'no', confidence: 0.9 } };
const withUsage: Reply = { kind: 'completion', payload: { answers, usage: { input_tokens: 5000 } } };
const withoutUsage: Reply = { kind: 'completion', payload: { answers } };
const timeout: Reply = { kind: 'timeout' };
const unreadable: Reply = { kind: 'completion', payload: { answers: {} } };

/** The feature's real guard factory over a kernel whose secret sender is scripted; `sent` is what left the machine. */
const wired = (reply: Reply, clock: () => number = () => NOW) => {
  const sent: { readonly body: Record<string, unknown> }[] = [];
  const kernel = {
    secrets: {
      send: async (_name: string, request: { body?: string }) => {
        sent.push({ body: JSON.parse(request.body ?? '{}') as Record<string, unknown> });
        return reply;
      },
    },
    log: { info: () => undefined, warn: () => undefined },
    redaction: {},
    state: {},
  };
  const late: Record<string, unknown> = {};
  feature.register({ kernel, nowMs: clock, configStore: {}, late, host: {} } as never);
  const ports = late.stuckPorts as { guard: never; stuckBudget: { take(limit: number): boolean } };
  return { sent, guard: ports.guard as never, stuckBudget: ports.stuckBudget };
};

const priced = (jevUsdPerDay: number) =>
  enabled({
    layers: { jev: true, llm: true },
    caps: { ...enabled().caps, jevUsdPerDay },
    guard: { ...enabled().guard, usdPerMillionInputTokens: 100, model: 'jev-priced' },
  });

/** What one stuck question is estimated at before it is sent (the length of what is sent, at the price of 100), measured with a stop that has room. */
const stuckEstimate = async (): Promise<number> => {
  const rig = wired(withoutUsage);
  const subject = harness({ config: priced(100), fleet: [session({ id: 's1' })], guardPort: rig.guard });
  await new WardenStuckAsker(subject.ports).ask(look);
  return (Math.ceil(JSON.stringify(rig.sent[0]?.body).length / 3) / 1_000_000) * 100;
};

/** The stop whose hour's share (a quarter) has exactly this much room: an ask of 1x fits once, of 2x never twice. */
const stopWithHourRoom = (hourRoomUsd: number): number => hourRoomUsd / 0.25;

const stuckRound = async (reply: Reply) => {
  const rig = wired(reply);
  const subject = harness({
    config: priced(stopWithHourRoom(1.5 * (await stuckEstimate()))),
    fleet: [session({ id: 's1' })],
    guardPort: rig.guard,
  });
  const asker = new WardenStuckAsker(subject.ports);
  const rounds: number[] = [];
  for (let index = 0; index < 3; index += 1) {
    const answer = await asker.ask(look);
    if (answer.judgement !== undefined) await asker.note(answer.judgement);
    rounds.push(rig.sent.length);
  }
  return { rig, subject, rounds };
};

describe('the stuck question is charged at the price the settings name, and the day’s cap then holds', () => {
  it.each([
    ['a reply without a token count', withoutUsage],
    ['a reply with a token count', withUsage],
    ['a timeout', timeout],
  ] as const)(
    'should count %s into the day’s dollars and send no second call over a stop with room for one ask',
    async (_name, reply) => {
      // Act
      const { rig, subject, rounds } = await stuckRound(reply);

      // Assert
      expect(rounds).toEqual([1, 1, 1]);
      expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(0);
      expect(rig.sent[0]?.body.model).toBe('jev-priced');
    },
  );

  it('should charge a reply without a count by the length of what was sent at the configured price', async () => {
    // Act
    const { rig, subject } = await stuckRound(withoutUsage);

    // Assert
    const chars = JSON.stringify(rig.sent[0]?.body).length;
    expect(subject.state().triageDay?.jevUsd).toBeCloseTo((Math.ceil(chars / 3) / 1_000_000) * 100, 9);
  });
});

describe('the first ask is no exception to the stop', () => {
  it('should send nothing when one ask costs more than the hour’s share of the stop, and say so in the journal', async () => {
    // Arrange: a price of 100 dollars per million tokens makes one call of this length cost far more than a quarter of a tenth of a cent.
    const rig = wired(withoutUsage);
    const subject = harness({
      config: enabled({
        layers: { jev: true, llm: true },
        caps: { ...enabled().caps, jevUsdPerDay: 0.001 },
        guard: { ...enabled().guard, usdPerMillionInputTokens: 100 },
      }),
      fleet: [session({ id: 's1' })],
      guardPort: rig.guard,
    });
    const asker = new WardenStuckAsker(subject.ports);

    // Act
    for (let index = 0; index < 10; index += 1) {
      const answer = await asker.ask(look);
      if (answer.judgement !== undefined) await asker.note(answer.judgement);
    }

    // Assert
    expect(rig.sent).toHaveLength(0);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBe(0);
    expect(subject.journal.filter(entry => entry.data.why === 'too_big').length).toBeGreaterThan(0);
  });

  it('should send one when there is room for one, and not the second', async () => {
    // Arrange
    const rig = wired(withoutUsage);
    const subject = harness({
      config: priced(stopWithHourRoom(1.5 * (await stuckEstimate()))),
      fleet: [session({ id: 's1' })],
      guardPort: rig.guard,
    });
    const asker = new WardenStuckAsker(subject.ports);

    // Act
    for (let index = 0; index < 4; index += 1) {
      const answer = await asker.ask(look);
      if (answer.judgement !== undefined) await asker.note(answer.judgement);
    }

    // Assert
    expect(rig.sent).toHaveLength(1);
  });

  it('should send one when two ask at the same moment with room for one', async () => {
    // Arrange
    const rig = wired(withoutUsage);
    const subject = harness({
      config: priced(stopWithHourRoom(1.5 * (await stuckEstimate()))),
      fleet: [session({ id: 's1' })],
      guardPort: rig.guard,
    });
    const asker = new WardenStuckAsker(subject.ports);

    // Act
    const answers = await Promise.all([asker.ask(look), asker.ask(look)]);
    for (const answer of answers) if (answer.judgement !== undefined) await asker.note(answer.judgement);

    // Assert
    expect(rig.sent).toHaveLength(1);
  });

  it('should send nothing from the sweep’s own look when its ask costs more than the stop, and say so once on the page', async () => {
    // Arrange
    const rig = wired(unreadable);
    const subject = harness({ config: priced(0.001), fleet: [triageable('s1')], guardPort: rig.guard });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    expect(rig.sent).toHaveLength(0);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBe(0);
    expect(subject.state().jevCapSkips ?? []).toHaveLength(1);
  });

  it('should send to the endpoint and model the settings name, to that host only', async () => {
    // Arrange: a change to either is HELD for the owner (wardenLoosens), so the settings in effect are the owner's
    const sentTo: string[] = [];
    const bodies: { model?: unknown }[] = [];
    const late: Record<string, unknown> = {};
    const kernel = {
      secrets: {
        send: async (_name: string, request: { url: string; body?: string }) => {
          sentTo.push(request.url);
          bodies.push(JSON.parse(request.body ?? '{}') as { model?: unknown });
          return withoutUsage;
        },
      },
      log: { info: () => undefined, warn: () => undefined },
      redaction: {},
      state: {},
    };
    feature.register({ kernel, nowMs: () => NOW, configStore: {}, late, host: {} } as never);
    const guard = (
      late.stuckPorts as { guard: (settings: unknown) => { judge(set: unknown): Promise<unknown> } }
    ).guard({
      threshold: 0.7,
      model: 'jev-priced',
      endpoint: 'https://jev.example.test/v1/x',
      usdPerMillionInputTokens: 1,
    });

    // Act
    await guard.judge({ snapshot: stuckSnapshot(look), questions: [STUCK_QUESTION] });

    // Assert
    expect(sentTo).toEqual(['https://jev.example.test/v1/x']);
    expect(bodies[0]?.model).toBe('jev-priced');
  });
});

describe('the stuck question has an hour of its own', () => {
  it('should not send the 61st question within an hour, say so once, and go on an hour later', async () => {
    // Arrange: the feature's own hourly count and guard, on a clock the test moves
    let now = NOW;
    const rig = wired(withUsage, () => now);
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: true } }),
      fleet: [session({ id: 's1' })],
      guardPort: rig.guard,
    });
    const asker = new WardenStuckAsker({ ...subject.ports, stuckBudget: rig.stuckBudget });

    // Act
    for (let index = 0; index < 60; index += 1) await asker.ask(look);
    const first = rig.sent.length;
    const held = await asker.ask(look);
    const afterHeld = rig.sent.length;
    now += 61 * 60_000;
    await asker.ask(look);

    // Assert
    expect(first).toBe(60);
    expect(held).toEqual({ verdict: 'unavailable' });
    expect(afterHeld).toBe(60);
    expect(rig.sent.length).toBe(61);
    expect(
      subject.journal.filter(entry => entry.type === 'fleet.warden_jev_held' && entry.data.why === 'hourly'),
    ).toHaveLength(1);
  });
});

describe('the sweep’s own call to Jev is charged the same way', () => {
  it('should count a reply it could not read into the day’s dollars at the configured price', async () => {
    // Arrange
    const rig = wired(unreadable);
    const subject = harness({ config: priced(1), fleet: [triageable('s1')], guardPort: rig.guard });

    // Act
    await subject.service.run({ force: false });

    // Assert
    expect(rig.sent.length).toBeGreaterThan(0);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(0);
    expect(rig.sent[0]?.body.model).toBe('jev-priced');
  });
});

describe('the guard is built from the settings in effect', () => {
  it('should send the saved model and carry the saved price into every judgement', async () => {
    // Arrange
    const rig = wired(withoutUsage);
    const guard = (rig.guard as (settings: unknown) => { judge(set: unknown): Promise<{ costUsd?: number }> })({
      threshold: 0.7,
      model: 'jev-priced',
      usdPerMillionInputTokens: 100,
    });

    // Act
    const judged = await guard.judge({ snapshot: stuckSnapshot(look), questions: [STUCK_QUESTION] });

    // Assert
    expect(rig.sent[0]?.body.model).toBe('jev-priced');
    expect(judged.costUsd).toBeGreaterThan(0);
  });
});

describe('ONE daily dollar stop for every ask to Jev', () => {
  const decisionReply = {
    kind: 'completion',
    payload: { answers: { wake: { choice: 'no', confidence: 0.9 } } },
  } as const;

  /** The stuck question's guard and the decision API over ONE state: the decision API asks through the stop the feature binds. */
  const rigOneStop = (
    jevUsdPerDay: number,
    outcome: unknown = decisionReply,
    options: {
      readonly day?: () => Promise<SpendStopDay>;
      readonly exclusive?: <T>(work: () => Promise<T>) => Promise<T>;
      /** The decision's call stays out until this resolves: an ask on its way. */
      readonly hold?: Promise<void>;
    } = {},
  ) => {
    const rig = wired(withoutUsage);
    const subject = harness({
      config: enabled({
        layers: { jev: true, llm: true },
        caps: { ...enabled().caps, jevUsdPerDay },
        guard: { ...enabled().guard, usdPerMillionInputTokens: 100 },
      }),
      fleet: [session({ id: 's1' })],
      guardPort: rig.guard,
    });
    // The two lanes see each other's asks on their way, as the feature wires them (060-stuck-ladder).
    let stopOfDecisions: SpendStop | undefined;
    const asker = new WardenStuckAsker({ ...subject.ports, decisionsOnItsWay: () => stopOfDecisions?.onItsWay() ?? 0 });
    const sentByDecisions: string[] = [];
    const decisions = new WardenDecisions({
      config: () => ({ enabled: true }),
      jevKeyNamed: () => true,
      authorizer: {
        send: async (_name, _hosts, call) => {
          sentByDecisions.push(call.body ?? '');
          await options.hold;
          return outcome as never;
        },
      },
      stopwatch: { monotonicMs: () => 0 },
      redactor: { batch: async work => await work({ text: async text => text }) },
      budget: new CallBudget(() => NOW),
      warn: () => undefined,
    });
    const stop = new SpendStop({
      day: options.day ?? (async () => await asker.day()),
      write: async cost =>
        await (options.exclusive ?? (async work => await work()))(async () => await asker.noteSpend(cost)),
      others: () => asker.onItsWay(),
    });
    stopOfDecisions = stop;
    decisions.bindSpend(stop);
    const ask = async () =>
      await decisions.decide({ case: 'watch', text: 'build', context: { question: 'Wake the lead?', facts: {} } });
    return { rig, subject, asker, sentByDecisions, ask, stop };
  };

  /** What one decision is estimated at (the length of what is sent at the price of 100), measured with a stop that has room. */
  const decisionEstimate = async (): Promise<number> => {
    const probe = rigOneStop(100);
    await probe.ask();
    await probe.stop.idle();
    return (Math.ceil((probe.sentByDecisions[0]?.length ?? 0) / 3) / 1_000_000) * 100;
  };

  it('should charge a decision at the price in effect: the length of what was sent, at that price', async () => {
    // Arrange
    const { subject, sentByDecisions, ask, stop } = rigOneStop(100);

    // Act
    await ask();
    await stop.idle();

    // Assert
    expect(sentByDecisions).toHaveLength(1);
    const tokens = Math.ceil((sentByDecisions[0]?.length ?? 0) / 3);
    expect(subject.state().triageDay?.jevUsd).toBeCloseTo((tokens / 1_000_000) * 100, 9);
  });

  it('should send no decision when one costs more than the hour’s share of the stop: stop of a tenth of a cent', async () => {
    // Arrange
    const { sentByDecisions, ask } = rigOneStop(0.001);

    // Act
    const answer = await ask();

    // Assert
    expect(sentByDecisions).toHaveLength(0);
    expect(answer).toBeNull();
  });

  it('should stop the decision API at the day’s cap: one call, then none, with room for one', async () => {
    // Arrange
    const { sentByDecisions, ask } = rigOneStop(stopWithHourRoom(1.5 * (await decisionEstimate())));

    // Act
    const answers = [await ask(), await ask(), await ask()];

    // Assert
    expect(sentByDecisions).toHaveLength(1);
    expect(answers[1]).toBeNull();
    expect(answers[2]).toBeNull();
  });

  it('should count a decision that timed out after sending, and stop the next one', async () => {
    // Arrange
    const estimate = await decisionEstimate();
    const { subject, sentByDecisions, ask, stop } = rigOneStop(stopWithHourRoom(1.5 * estimate), { kind: 'timeout' });

    // Act
    await ask();
    await ask();
    await stop.idle();

    // Assert
    expect(sentByDecisions).toHaveLength(1);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(estimate * 0.9);
  });

  it('should stop the stuck question and the decisions together: what one spends the other cannot', async () => {
    // Arrange: an hour's room for the stuck question and half of a decision: what one spends the other cannot
    const room = (await stuckEstimate()) + 0.5 * (await decisionEstimate());
    const { rig, asker, sentByDecisions, ask } = rigOneStop(stopWithHourRoom(room));

    // Act: the stuck question spends the day first
    const stuck = await asker.ask(look);
    if (stuck.judgement !== undefined) await asker.note(stuck.judgement);
    const decision = await ask();
    const stuckAgain = await asker.ask(look);

    // Assert
    expect(rig.sent).toHaveLength(1);
    expect(sentByDecisions).toHaveLength(0);
    expect(decision).toBeNull();
    expect(stuckAgain).toEqual({ verdict: 'unavailable' });
  });

  it('should make the stuck question wait while a decision on its way takes the last room', async () => {
    // Arrange: an hour's room for one decision and half of a stuck question
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => {
      release = resolve;
    });
    const room = (await decisionEstimate()) + 0.5 * (await stuckEstimate());
    const { rig, asker, sentByDecisions, ask, stop } = rigOneStop(stopWithHourRoom(room), decisionReply, { hold });

    // Act: the decision is out and not answered yet; the stuck question is asked meanwhile
    const first = ask();
    while (sentByDecisions.length === 0) await new Promise(resolve => setTimeout(resolve, 0));
    const stuck = await asker.ask(look);
    release();
    await first;
    await stop.idle();

    // Assert
    expect(sentByDecisions).toHaveLength(1);
    expect(stuck).toEqual({ verdict: 'unavailable' });
    expect(rig.sent).toHaveLength(0);
  });

  it('should send one call in all when a stuck question and a decision ask at the same moment with room for one', async () => {
    // Arrange: an hour's room for the stuck question and half of a decision
    const room = (await stuckEstimate()) + 0.5 * (await decisionEstimate());
    const { rig, asker, sentByDecisions, ask, stop } = rigOneStop(stopWithHourRoom(room));

    // Act
    const [stuck] = await Promise.all([asker.ask(look), ask()]);
    if (stuck.judgement !== undefined) await asker.note(stuck.judgement);
    await stop.idle();

    // Assert
    expect(rig.sent.length + sentByDecisions.length).toBe(1);
  });

  it('should ask nothing when the stored day cannot be read: a day that cannot be read is closed', async () => {
    // Arrange
    const { sentByDecisions, ask } = rigOneStop(100, decisionReply, {
      day: async () => {
        throw new Error('state damaged');
      },
    });

    // Act
    const answer = await ask();

    // Assert
    expect(answer).toBeNull();
    expect(sentByDecisions).toHaveLength(0);
  });

  it('should answer at once while a look holds the sweep’s section, and the next ask already sees the charge', async () => {
    // Arrange: the section is held until the test lets go (a look after a restart can hold it for minutes)
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const estimate = await decisionEstimate();
    const { subject, sentByDecisions, ask, stop } = rigOneStop(stopWithHourRoom(1.5 * estimate), decisionReply, {
      exclusive: async work => {
        await held;
        return await work();
      },
    });

    // Act: the first answer must not wait for the section
    await ask();
    const second = await ask();

    // Assert: the second ask sees the first one's cost although nothing is stored yet
    expect(second).toBeNull();
    expect(sentByDecisions).toHaveLength(1);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBe(0);
    release();
    await stop.idle();
    expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(estimate * 0.9);
  });

  it('should keep the charge when the write fails, so the stop still bites', async () => {
    // Arrange
    const { sentByDecisions, ask } = rigOneStop(stopWithHourRoom(1.5 * (await decisionEstimate())), decisionReply, {
      exclusive: async () => {
        throw new Error('write refused');
      },
    });

    // Act
    await ask();
    const second = await ask();

    // Assert
    expect(second).toBeNull();
    expect(sentByDecisions).toHaveLength(1);
  });

  it('should make one call when five ask at the same moment with room for one', async () => {
    // Arrange
    const { sentByDecisions, ask } = rigOneStop(stopWithHourRoom(1.5 * (await decisionEstimate())));

    // Act
    await Promise.all([ask(), ask(), ask(), ask(), ask()]);

    // Assert
    expect(sentByDecisions).toHaveLength(1);
  });

  it('should be bound by the feature: the decision API asks through the stuck asker’s own day', () => {
    // Arrange
    const bound: unknown[] = [];
    const late: Record<string, unknown> = {};
    const kernel = {
      secrets: { send: async () => withoutUsage },
      log: { info: () => undefined, warn: () => undefined },
      redaction: {},
      state: {},
    };

    // Act
    feature.register({
      kernel,
      nowMs: () => NOW,
      configStore: {},
      late,
      host: { decisions: { bindSpend: (spend: unknown) => bound.push(spend) } },
    } as never);

    // Assert
    expect(bound).toHaveLength(1);
    expect(typeof (bound[0] as { claim?: unknown }).claim).toBe('function');
  });
});
