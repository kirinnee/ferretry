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

/** A stuck asker and the ONE stop over the same state, as the feature builds them (060-stuck-ladder). */
const oneStopFor = (ports: ConstructorParameters<typeof WardenStuckAsker>[0]) => {
  let stop: SpendStop | undefined;
  const asker: WardenStuckAsker = new WardenStuckAsker({
    ...ports,
    spend: { claim: async chars => await stop?.claim(chars) },
  });
  stop = new SpendStop({ day: async () => await asker.day(), write: async cost => await asker.noteSpend(cost) });
  return { asker, stop };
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
    const { asker, stop } = oneStopFor(subject.ports);

    // Act
    for (let index = 0; index < 4; index += 1) {
      const answer = await asker.ask(look);
      if (answer.judgement !== undefined) await asker.note(answer.judgement);
    }
    await stop.idle();

    // Assert
    expect(rig.sent).toHaveLength(1);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(0);
  });

  it('should send one when two ask at the same moment with room for one', async () => {
    // Arrange
    const rig = wired(withoutUsage);
    const subject = harness({
      config: priced(stopWithHourRoom(1.5 * (await stuckEstimate()))),
      fleet: [session({ id: 's1' })],
      guardPort: rig.guard,
    });
    const { asker, stop } = oneStopFor(subject.ports);

    // Act
    const answers = await Promise.all([asker.ask(look), asker.ask(look)]);
    for (const answer of answers) if (answer.judgement !== undefined) await asker.note(answer.judgement);
    await stop.idle();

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
      /** The stuck question's call, the sweep's big check and the stuck question's redactor stay out until these resolve. */
      readonly gates?: {
        readonly stuck?: Promise<void>;
        readonly sweep?: Promise<void>;
        readonly redactor?: Promise<void>;
      };
      readonly fleet?: ReturnType<typeof session>[];
      /** The guard's price per million input tokens (100 unless a row needs an ask of an exact size). */
      readonly price?: number;
      /** What the provider side answers to the stuck question and the sweep's check (a completion without a count unless a row says). */
      readonly reply?: Reply;
    } = {},
  ) => {
    const rig = wired(options.reply ?? withoutUsage);
    const claimed: { readonly lane: string; readonly chars: number }[] = [];
    let stop: SpendStop | undefined;
    /** The one stop, as each lane reaches it; what each lane claims is written down. */
    const through = (lane: string) => ({
      claim: async (chars: number) => {
        claimed.push({ lane, chars });
        return await stop?.claim(chars);
      },
    });
    // The real guard of the feature's wiring, its call held on a gate: the stuck question's and the sweep's are told apart by their question.
    const gated = ((settings: unknown) => {
      const real = (
        rig.guard as unknown as (s: unknown) => { judge(set: { questions: { id: string }[] }): Promise<unknown> }
      )(settings);
      return {
        judge: async (set: { questions: { id: string }[] }) => {
          await (set.questions.some(question => question.id === STUCK_QUESTION.id)
            ? options.gates?.stuck
            : options.gates?.sweep);
          return await real.judge(set);
        },
      };
    }) as never;
    const subject = harness({
      config: enabled({
        layers: { jev: true, llm: true },
        caps: { ...enabled().caps, jevUsdPerDay },
        guard: { ...enabled().guard, usdPerMillionInputTokens: options.price ?? 100 },
      }),
      fleet: options.fleet ?? [session({ id: 's1' })],
      guardPort: gated,
      spend: through('sweep'),
    });
    // The two lanes see each other's asks on their way, as the feature wires them (060-stuck-ladder).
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
    const asker: WardenStuckAsker = new WardenStuckAsker({
      ...subject.ports,
      spend: through('stuck'),
      redactor: {
        batch: async work => {
          await options.gates?.redactor;
          return await subject.ports.redactor.batch(work);
        },
      },
    });
    stop = new SpendStop({
      day: options.day ?? (async () => await asker.day()),
      write: async cost =>
        await (options.exclusive ?? (async work => await work()))(async () => await asker.noteSpend(cost)),
    });
    decisions.bindSpend(through('decision'));
    const ask = async () =>
      await decisions.decide({ case: 'watch', text: 'build', context: { question: 'Wake the lead?', facts: {} } });
    const runSweep = async () => await subject.service.run({ force: false });
    return { rig, subject, asker, sentByDecisions, ask, stop, claimed, runSweep };
  };

  /** What one ask of each lane is estimated at (its length, at the price of 100), measured with a stop that has room. */
  const laneEstimates = async () => {
    const probe = rigOneStop(100, decisionReply, { fleet: [triageable('s1')] });
    await probe.runSweep();
    await probe.asker.ask(look);
    await probe.ask();
    await probe.stop.idle();
    const of = (lane: string) => {
      const chars = probe.claimed.find(claim => claim.lane === lane)?.chars ?? 0;
      return (Math.ceil(chars / 3) / 1_000_000) * 100;
    };
    return { sweep: of('sweep'), stuck: of('stuck'), decision: of('decision') };
  };
  const until = async (done: () => boolean) => {
    for (let index = 0; index < 1_000 && !done(); index += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const gate = () => {
    let open: () => void = () => undefined;
    const closed = new Promise<void>(resolve => {
      open = resolve;
    });
    return { closed, open };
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

  it('should make the other two lanes wait while the sweep’s big check is on its way with the last room', async () => {
    // Arrange: room for the sweep's check and half of the smaller of the others
    const e = await laneEstimates();
    const held = gate();
    const r = rigOneStop(stopWithHourRoom(e.sweep + 0.5 * Math.min(e.stuck, e.decision)), decisionReply, {
      fleet: [triageable('s1')],
      gates: { sweep: held.closed },
    });

    // Act: the check has its room and is out; the other two ask meanwhile
    const sweeping = r.runSweep();
    await until(() => r.claimed.some(claim => claim.lane === 'sweep'));
    const stuck = await r.asker.ask(look);
    const decided = await r.ask();
    held.open();
    await sweeping;
    await r.stop.idle();

    // Assert
    expect(stuck).toEqual({ verdict: 'unavailable' });
    expect(decided).toBeNull();
    expect(r.sentByDecisions).toHaveLength(0);
    expect(r.rig.sent).toHaveLength(1);
  });

  it('should make the sweep’s big check wait while a decision on its way takes the last room', async () => {
    // Arrange
    const e = await laneEstimates();
    const held = gate();
    const r = rigOneStop(stopWithHourRoom(e.decision + 0.5 * Math.min(e.sweep, e.stuck)), decisionReply, {
      fleet: [triageable('s1')],
      hold: held.closed,
    });

    // Act
    const deciding = r.ask();
    await until(() => r.sentByDecisions.length > 0);
    await r.runSweep();
    held.open();
    await deciding;
    await r.stop.idle();

    // Assert: the check was not sent and is said once on the page
    expect(r.rig.sent).toHaveLength(0);
    expect(r.subject.state().jevCapSkips ?? []).toHaveLength(1);
  });

  it('should make the sweep’s big check wait while a stuck question on its way takes the last room', async () => {
    // Arrange
    const e = await laneEstimates();
    const held = gate();
    const r = rigOneStop(stopWithHourRoom(e.stuck + 0.5 * Math.min(e.sweep, e.decision)), decisionReply, {
      fleet: [triageable('s1')],
      gates: { stuck: held.closed },
    });

    // Act
    const asking = r.asker.ask(look);
    await until(() => r.claimed.some(claim => claim.lane === 'stuck'));
    await r.runSweep();
    const decided = await r.ask();
    held.open();
    await asking;
    await r.stop.idle();

    // Assert
    expect(r.rig.sent).toHaveLength(1);
    expect(r.subject.state().jevCapSkips ?? []).toHaveLength(1);
    expect(decided).toBeNull();
  });

  it('should count a cost that was stored while the stuck question’s redactor was working', async () => {
    // Arrange: room for one decision and half of a stuck question
    const e = await laneEstimates();
    const held = gate();
    const r = rigOneStop(stopWithHourRoom(e.decision + 0.5 * e.stuck), decisionReply, {
      gates: { redactor: held.closed },
    });

    // Act: the stuck question read the day, and is in the redactor; a decision is asked and its cost stored meanwhile
    const asking = r.asker.ask(look);
    await r.ask();
    await r.stop.idle();
    held.open();
    const stuck = await asking;

    // Assert: it claims after the redactor, from the day as it is then
    expect(stuck).toEqual({ verdict: 'unavailable' });
    expect(r.rig.sent).toHaveLength(0);
  });

  it.each([
    [
      'an ask of 0.0399 is too big for the hour of 0.025: nothing is sent, for two watches at the same moment',
      0.0399,
      0,
    ],
    ['an ask of 0.02 fits the hour of 0.025 once: one is sent, not two', 0.02, 1],
  ] as const)('should hold the hour of 0.025 for two decisions at the same moment: %s', async (_name, askUsd, sent) => {
    // Arrange: a stop of 0.1 dollars (its hour's quarter is 0.025) and a price that makes one decision cost exactly `askUsd`
    const atHundred = await decisionEstimate();
    const { sentByDecisions, ask, stop } = rigOneStop(0.1, decisionReply, { price: (100 * askUsd) / atHundred });

    // Act
    await Promise.all([ask(), ask()]);
    await stop.idle();

    // Assert
    expect(sentByDecisions).toHaveLength(sent);
  });

  it('should book nothing for a call that was never sent: with no key set the day stays at 0, for the stuck question and for the sweep', async () => {
    // Arrange: a stop with room, and a kernel that answers that no key is set (nothing leaves the machine)
    const notSet = { kind: 'refused', refused: 'not_configured' } as unknown as Reply;
    const r = rigOneStop(100, decisionReply, { fleet: [triageable('s1')], reply: notSet });

    // Act
    const stuck = await r.asker.ask(look);
    if (stuck.judgement !== undefined) await r.asker.note(stuck.judgement);
    await r.runSweep();
    await r.stop.idle();

    // Assert
    expect(r.subject.state().triageDay?.jevUsd ?? 0).toBe(0);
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
