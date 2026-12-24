import { describe, it } from 'bun:test';
import should from 'should';
import { jevHandoffKey } from '../../daemon/lib/index.ts';
import {
  at,
  enabled,
  escalated,
  harness,
  JEV_INVESTIGATE,
  JEV_SKIP,
  journalTypes,
  no,
  session,
  triageable,
} from './sweep-harness.ts';

/**
 * The Warden needing the owner, end to end through a sweep: the notification it sends, the one it clears,
 * and the old escalation items it retires.
 */

const jevOnly = (overrides: Parameters<typeof enabled>[0] = {}) =>
  enabled({ layers: { jev: true, llm: false }, ...overrides });

describe('a sweep raises the owner’s card', () => {
  it('should raise ONE card for a flag Jev handed on with no investigation to follow, and remember why', async () => {
    // Arrange
    const subject = harness({
      config: jevOnly(),
      fleet: [triageable('s1')],
      // Parked on its quota, so the one question left is Jev's: did it finish on purpose? 42% sure it did not.
      guard: [{ answers: { finished_on_purpose: no(0.42) } }],
      settings: { machineName: () => 'studio-box' },
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(subject.state().jevHandoffs?.[jevHandoffKey('s1', 'quota_reset_passed')]).match({
      at: at(0),
      status: 'rate_limited',
      why: 'not_sure_enough',
      confidence: 0.42,
      node: 'finished_on_purpose',
      path: [
        { node: 'running', kind: 'fact', answer: 'no' },
        { node: 'finished_on_purpose', kind: 'judgement', answer: 'no', confidence: 0.42 },
        { node: 'quota_or_provider', kind: 'fact', answer: 'yes' },
      ],
    });
    should(subject.board('s1')).deepEqual([escalated('quota_reset_passed')]);
    should(subject.raises[0]?.request).match({
      reason: 'jev',
      notice: true,
      ping: true,
      title: 'A ferret can resume now',
      why: 'Warden took a first look and could not settle it. Please have a look.',
    });
    should(JSON.stringify(subject.raises[0]?.request)).containEql(
      'Jev could not answer “Did it finish on purpose?” surely enough (42% sure, below your bar).',
    );
    // Self-contained: the facts the daemon saw and Jev's own answers are on the card.
    should(JSON.stringify(subject.raises[0]?.request)).containEql(
      'What the daemon saw: Is the agent program running: no; Is it out of quota, or is its provider down: yes.',
    );
    should(JSON.stringify(subject.raises[0]?.request)).containEql('Did it finish on purpose: no (42% sure)');
    should(subject.state().notified).deepEqual({ 's1|warden:ask:quota_reset_passed': at(0) });
    should(subject.raises[0]?.request.premise).containEql('on studio-box');
    should(journalTypes(subject).filter(type => type === 'fleet.warden_escalated')).have.length(1);
    should(subject.journal.find(entry => entry.type === 'fleet.warden_escalated')?.data).match({
      reason: 'jev',
      change: 'created',
    });
  });

  it('should list a second flag of a ferret already told quietly, and count no second ask', async () => {
    // Arrange: s1 was already told about another class of flag and that one still stands.
    const subject = harness({
      config: jevOnly(),
      fleet: [triageable('s1')],
      guard: [{ answers: { finished_on_purpose: no(0.42) } }],
      state: { notified: { 's1|warden:ask:sus_thinking': at(-5) } },
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).have.length(1);
    should(subject.raises[0]?.request.ping).be.undefined();
    should(subject.raises[0]?.request.notice).be.true();
    should(subject.state().daily?.[0]?.asked).eql({ auto: 0, jev: 0, llm: 0 });
  });

  it('should say Jev does not judge a ferret it cannot see, rather than that nothing could look', async () => {
    // Arrange: a working ferret the liveness monitor has not looked at is a `dead_monitor`, which Jev never judges.
    const subject = harness({ config: jevOnly(), fleet: [session({ id: 's1', hasLiveMonitor: false })] });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.guarded).be.empty();
    should(subject.state().jevHandoffs?.[jevHandoffKey('s1', 'dead_monitor')]).match({
      why: 'not_judgeable',
      confidence: 0,
    });
    should(subject.raises[0]?.request).match({ reason: 'jev' });
    should(subject.raises[0]?.request.context).containEql('Jev does not judge this kind of flag.');
  });

  it('should raise nothing while investigations can follow', async () => {
    // Arrange
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: true } }),
      fleet: [triageable('s1')],
      guard: [JEV_INVESTIGATE],
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).be.empty();
  });

  it('should raise nothing while the Warden is off, and clear what it raised before', async () => {
    // Arrange
    const subject = harness({ config: enabled({ enabled: false }), fleet: [triageable('s1')] });
    subject.seedBoard('s1', [escalated('quota_reset_passed')]);

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises).be.empty();
    should(subject.resolved).match([{ sessionId: 's1', sourceRef: 'warden:ask:quota_reset_passed' }]);
  });

  it('should clear the card once Jev, asked afresh, is sure the ferret is fine', async () => {
    // Arrange
    const subject = harness({ config: jevOnly(), fleet: [triageable('s1')], guard: [JEV_INVESTIGATE, JEV_SKIP] });
    await subject.service.run({ force: false });
    subject.setState({ ...subject.state(), passedOn: [] });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.board('s1')).deepEqual([]);
    should(subject.resolved[0]?.note).match(/no longer waits on you/u);
  });

  it('should raise ONE card for a daemon that watches no ferret, however many it has', async () => {
    // Arrange
    const fleet = Array.from({ length: 15 }, (_, index) => session({ id: `s${index + 1}`, hasLiveMonitor: false }));
    const subject = harness({
      config: enabled({ layers: { jev: false, llm: false } }),
      fleet,
      settings: { supervisesMonitors: false },
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    const refs = subject.raises.map(entry => `${entry.sessionId}|${entry.request.sourceRef}`);
    should(new Set(refs)).deepEqual(new Set(['s1|warden:ask:fleet:dead_monitor:daemon:no-monitor-subsystem']));
    should(subject.raises[0]?.request).match({ notice: true, title: '15 ferrets are not being watched' });
  });

  it('should write a card even when the machine has no name', async () => {
    // Arrange
    const subject = harness({
      config: jevOnly(),
      fleet: [triageable('s1')],
      guard: [JEV_INVESTIGATE],
      settings: { machineName: () => '' },
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.raises[0]?.request.premise).not.containEql(' on ');
  });
});

describe('a sweep counts the owner being asked', () => {
  it('should count a notification once per episode, as asked by whoever handed it on', async () => {
    // Arrange
    const subject = harness({
      config: jevOnly(),
      fleet: [triageable('s1')],
      guard: [{ otherwise: no(0.42) }],
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    const today = subject.state().daily?.at(-1);
    should(today?.asked).match({ auto: 0, jev: 1, llm: 0 });
  });
});
