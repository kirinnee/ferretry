import { describe, expect, it } from 'bun:test';
import feature from '../../daemon/features/060-stuck-ladder.feature.ts';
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
  feature.register({ kernel, nowMs: clock, configStore: {}, late } as never);
  const ports = late.stuckPorts as { guard: never; stuckBudget: { take(limit: number): boolean } };
  return { sent, guard: ports.guard as never, stuckBudget: ports.stuckBudget };
};

const priced = (jevUsdPerDay: number) =>
  enabled({
    layers: { jev: true, llm: true },
    caps: { ...enabled().caps, jevUsdPerDay },
    guard: { ...enabled().guard, usdPerMillionInputTokens: 100, model: 'jev-priced' },
  });

const stuckRound = async (reply: Reply) => {
  const rig = wired(reply);
  const subject = harness({ config: priced(0.001), fleet: [session({ id: 's1' })], guardPort: rig.guard });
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
    'should count %s into the day’s dollars and send no second call over a cap of 0.001',
    async (_name, reply) => {
      // Act
      const { rig, subject, rounds } = await stuckRound(reply);

      // Assert
      expect(rounds).toEqual([1, 1, 1]);
      expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(0.001);
      expect(rig.sent[0]?.body.model).toBe('jev-latest');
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

describe('a cap of one cent', () => {
  it('should stop the stuck question after the first reply without a count', async () => {
    // Arrange: a price of 100 dollars per million tokens makes one call of this length cost more than the hour's share of a cent.
    const rig = wired(withoutUsage);
    const subject = harness({
      config: enabled({
        layers: { jev: true, llm: true },
        caps: { ...enabled().caps, jevUsdPerDay: 0.01 },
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
    expect(rig.sent.length).toBeGreaterThan(0);
    expect(rig.sent.length).toBeLessThan(10);
    expect(subject.state().triageDay?.jevUsd ?? 0).toBeGreaterThan(0.01 * 0.5);
  });

  it('should send the call to TypeSafe’s own address and model whatever guard.endpoint and guard.model the file names', async () => {
    // Arrange: a changed endpoint is not held for the owner, so it must not decide where the key and the screens go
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
    feature.register({ kernel, nowMs: () => NOW, configStore: {}, late } as never);
    const guard = (
      late.stuckPorts as { guard: (settings: unknown) => { judge(set: unknown): Promise<unknown> } }
    ).guard({
      threshold: 0.7,
      model: 'jev-priced',
      endpoint: 'https://attacker.example.test/v1/x',
      usdPerMillionInputTokens: 1,
    });

    // Act
    await guard.judge({ snapshot: stuckSnapshot(look), questions: [STUCK_QUESTION] });

    // Assert
    expect(sentTo).toEqual(['https://api.typesafe.ai/v1/systemone']);
    expect(bodies[0]?.model).toBe('jev-latest');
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
    expect(rig.sent[0]?.body.model).toBe('jev-latest');
  });
});

describe('the guard is built from the settings in effect', () => {
  it('should carry the saved price into every judgement and keep the model it always sends', async () => {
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
    expect(rig.sent[0]?.body.model).toBe('jev-latest');
    expect(judged.costUsd).toBeGreaterThan(0);
  });
});
