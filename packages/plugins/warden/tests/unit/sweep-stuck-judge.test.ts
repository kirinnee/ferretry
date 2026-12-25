import { describe, it } from 'bun:test';
import should from 'should';
import {
  STUCK_QUESTION,
  type StuckLook,
  stuckSnapshot,
  stuckVerdict,
  WardenStuckAsker,
} from '../../daemon/lib/index.ts';
import { CallBudget } from '../../daemon/lib/decisions.ts';
import type { OutboundAuthorizerPort } from '../../daemon/lib/jev-ports.ts';
import { type JevJudgement, JevTriageGuard } from '../../daemon/lib/jev.ts';
import { enabled, harness, journalTypes, NOW, no, session, yes } from './sweep-harness.ts';

const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const look = (overrides: Partial<StuckLook> = {}): StuckLook => ({
  sessionId: 's1',
  assessment: { verdict: 'nudge', quietSeconds: 330, strongQuietSeconds: 330 },
  ledger: { lastSubprocessAt: iso(NOW - 8 * MINUTE), lastTokenAdvanceAt: iso(NOW - 6 * MINUTE) },
  nowMs: NOW,
  pane: 'building…',
  ...overrides,
});

const judgement = (answer: ReturnType<typeof yes>, extra: Partial<JevJudgement> = {}): JevJudgement => ({
  answers: { [STUCK_QUESTION.id]: answer },
  model: 'jev-latest',
  inputTokens: 100,
  latencyMs: 50,
  ...extra,
});

const withJev = (caps?: { jevUsdPerDay: number }) =>
  enabled({
    layers: { jev: true, llm: true },
    ...(caps === undefined ? {} : { caps: { ...enabled().caps, ...caps } }),
  });

describe('what the model is shown and what its answer means', () => {
  it('should show durations and the screen tail only, never the ferret’s words', () => {
    // Act
    const snapshot = stuckSnapshot(look());

    // Assert
    should(snapshot).match({
      anomaly: 'reflex_quiet',
      facts: { minutesQuiet: 5, minutesSinceSubprocess: 8, minutesSinceTokenAdvance: 6 },
      recentTurns: [],
      paneTail: 'building…',
    });
    should(snapshot.facts).not.have.property('minutesSinceCounterAdvance');
  });

  it.each([
    ['yes at 0.9', yes(0.9), 'stuck'],
    ['no at 0.9', no(0.9), 'working'],
    ['yes below the bar', yes(0.4), 'unsure'],
    ['no below the bar', no(0.4), 'unsure'],
  ] as const)('should read %s as %s', (_name, answer, expected) => {
    should(stuckVerdict(judgement(answer), 0.8)).equal(expected);
  });

  it('should read a missing key as unavailable and any other failure as unsure', () => {
    should(stuckVerdict(judgement(yes(1), { failure: { code: 'not_set' } }), 0.8)).equal('unavailable');
    should(stuckVerdict(judgement(yes(1), { failure: { code: 'timeout' } }), 0.8)).equal('unsure');
    should(stuckVerdict({ ...judgement(yes(1)), answers: {} }, 0.8)).equal('unsure');
  });
});

describe('the sweep asking the model about a quiet ferret', () => {
  const config = () =>
    harness({ config: withJev(), fleet: [session({ id: 's1' })], guard: [{ otherwise: yes(0.95) }] });

  it('should ask exactly one question and say stuck on a confident yes', async () => {
    // Arrange
    const subject = config();

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());

    // Assert
    should(asked.verdict).equal('stuck');
    should(subject.judged.length).equal(1);
    should(subject.judged[0]?.questions).match([{ id: STUCK_QUESTION.id }]);
    should(journalTypes(subject)).containEql('fleet.warden_stuck_asked');
  });

  it('should send the screen through the redactor first', async () => {
    // Arrange
    const subject = harness({
      config: withJev(),
      fleet: [session({ id: 's1' })],
      guard: [{ otherwise: yes(0.95) }],
      redact: text => text.replaceAll('hunter2', '•••'),
    });

    // Act
    await new WardenStuckAsker(subject.ports).ask(look({ pane: 'password hunter2 accepted' }));

    // Assert
    should(subject.guarded[0]?.paneTail).equal('password ••• accepted');
  });

  it('should send nothing and say unsure when the screen cannot be scrubbed', async () => {
    // Arrange
    const subject = harness({
      config: withJev(),
      fleet: [session({ id: 's1' })],
      guard: [{ otherwise: yes(0.95) }],
      redact: () => {
        throw new Error('scrubber down');
      },
    });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());

    // Assert
    should(asked).deepEqual({ verdict: 'unsure' });
    should(subject.judged).be.empty();
    should(journalTypes(subject)).containEql('fleet.warden_guard_unredacted');
  });

  it('should ask nothing while machine pressure holds optional work, and ask again once it clears', async () => {
    // Arrange
    const subject = config();
    let held = true;
    const asker = new WardenStuckAsker({ ...subject.ports, investigationsHeld: () => held });

    // Act
    const during = await asker.ask(look());
    const judgedDuring = subject.judged.length;
    held = false;
    const after = await asker.ask(look());

    // Assert
    should(during).deepEqual({ verdict: 'unavailable' });
    should(judgedDuring).equal(0);
    should(after.verdict).equal('stuck');
    should(subject.judged.length).equal(1);
  });

  it('should still ask when only the load holds optional work, and nothing when the daemon itself is late', async () => {
    // Arrange
    const subject = config();
    let daemonLate = false;
    const asker = new WardenStuckAsker({ ...subject.ports, investigationsHeld: () => true, jevHeld: () => daemonLate });

    // Act
    const underLoad = await asker.ask(look());
    daemonLate = true;
    const late = await asker.ask(look());

    // Assert
    should(underLoad.verdict).equal('stuck');
    should(late).deepEqual({ verdict: 'unavailable' });
    should(subject.judged.length).equal(1);
    should(journalTypes(subject).filter(type => type === 'fleet.warden_jev_held').length).equal(1);
  });

  it('should ask nothing when pressure rises while the screen is being scrubbed', async () => {
    // Arrange
    let held = false;
    const subject = harness({
      config: withJev(),
      fleet: [session({ id: 's1' })],
      guard: [{ otherwise: yes(0.95) }],
      redact: text => {
        held = true;
        return text;
      },
    });

    // Act
    const asked = await new WardenStuckAsker({ ...subject.ports, investigationsHeld: () => held }).ask(look());

    // Assert
    should(asked).deepEqual({ verdict: 'unavailable' });
    should(subject.judged).be.empty();
  });

  it('should not call the model with the Jev layer off, and say unavailable', async () => {
    // Arrange
    const subject = harness({ config: enabled(), fleet: [session({ id: 's1' })] });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());

    // Assert
    should(asked).deepEqual({ verdict: 'unavailable' });
    should(subject.judged).be.empty();
  });

  it('should not call the model once the day’s Jev spend is used up', async () => {
    // Arrange
    const subject = harness({ config: withJev({ jevUsdPerDay: 0 }), fleet: [session({ id: 's1' })] });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());

    // Assert
    should(asked.verdict).equal('unavailable');
    should(subject.judged).be.empty();
  });

  it('should say unavailable when the key is not set, and note the failure without charging', async () => {
    // Arrange
    const subject = harness({
      config: withJev(),
      fleet: [session({ id: 's1' })],
      guard: [{ failure: { code: 'not_set' }, costUsd: 0 }],
    });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());
    await new WardenStuckAsker(subject.ports).note(asked.judgement as JevJudgement);

    // Assert
    should(asked.verdict).equal('unavailable');
    should(subject.state().guard).match({ lastFailure: { code: 'not_set' } });
    should(subject.state().triageDay?.jevUsd).equal(0);
  });

  it('should count a real answer into the day’s Jev spend', async () => {
    // Arrange
    const subject = harness({
      config: withJev(),
      fleet: [session({ id: 's1' })],
      guard: [{ otherwise: no(0.95), costUsd: 0.002 }],
    });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());
    await new WardenStuckAsker(subject.ports).note(asked.judgement as JevJudgement);

    // Assert
    should(asked.verdict).equal('working');
    should(subject.state().triageDay?.jevUsd).equal(0.002);
  });

  it('should send nothing, say unsure and journal it when the redactor throws', async () => {
    // Arrange
    const subject = harness({
      config: withJev(),
      fleet: [session({ id: 's1' })],
      guard: [{ otherwise: yes(0.95) }],
      redact: () => {
        throw new Error('cannot scrub');
      },
    });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());

    // Assert
    should(asked).deepEqual({ verdict: 'unsure' });
    should(subject.judged).be.empty();
    should(subject.journal).deepEqual([
      { type: 'fleet.warden_guard_unredacted', data: { sessionId: 's1', kind: 'reflex_quiet' } },
    ]);
  });

  it('should leave the ferret alone (unsure) when the guard itself throws', async () => {
    // Arrange
    const subject = harness({ config: withJev(), fleet: [session({ id: 's1' })], guard: [new Error('boom')] });

    // Act
    const asked = await new WardenStuckAsker(subject.ports).ask(look());

    // Assert
    should(asked.verdict).equal('unsure');
  });
});

describe('the money of the one small question', () => {
  const config = () =>
    harness({ config: withJev(), fleet: [session({ id: 's1' })], guard: [{ otherwise: yes(0.95) }] });

  it('should hold the 61st question of an hour with one log line, and ask again when the hour has passed', async () => {
    // Arrange
    const subject = config();
    let now = NOW;
    const asker = new WardenStuckAsker({ ...subject.ports, stuckBudget: new CallBudget(() => now) });

    // Act
    for (let index = 0; index < 60; index += 1) await asker.ask(look());
    const sixty = subject.judged.length;
    const sixtyFirst = await asker.ask(look());
    now += 61 * MINUTE;
    const later = await asker.ask(look());

    // Assert
    should(sixty).equal(60);
    should(sixtyFirst).deepEqual({ verdict: 'unavailable' });
    should(subject.judged.length).equal(61);
    should(later.verdict).equal('stuck');
    should(
      subject.journal.filter(entry => entry.type === 'fleet.warden_jev_held' && entry.data.why === 'hourly'),
    ).have.length(1);
  });

  it('should grow the day’s dollars on a reply without a count, and make no call once the cap is reached', async () => {
    // Arrange: the REAL guard over an answer that names no usage, at a price that makes one call cost more than the hour's share
    const subject = config();
    let sends = 0;
    const authorizer: OutboundAuthorizerPort = {
      send: async () => {
        sends += 1;
        return {
          kind: 'completion',
          payload: { answers: { [STUCK_QUESTION.id]: { choice: 'no', confidence: 0.95 } } },
        };
      },
    };
    const asker = new WardenStuckAsker({
      ...subject.ports,
      guard: () => new JevTriageGuard(authorizer, { monotonicMs: () => 0 }, { usdPerMillionInputTokens: 3000 }),
    });

    // Act
    for (let index = 0; index < 6; index += 1) {
      const answer = await asker.ask(look());
      if (answer.judgement !== undefined) await asker.note(answer.judgement);
    }

    // Assert
    should(subject.state().triageDay?.jevUsd ?? 0).be.above(0);
    should(sends).equal(1);
  });
});
