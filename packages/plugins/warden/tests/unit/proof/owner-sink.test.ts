import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../../daemon/asks.ts';
import { wardenEscalationSourceRef, type WardenEscalationRaise } from '../../../daemon/lib/escalation.ts';
import type { ListedNoticesStore } from '../../../daemon/lib/machine-notices.ts';
import type { MoveProposal } from '../../../daemon/lib/move-proposal.ts';
import { wardenAsks } from '../../support/asks.ts';
import type { WardenBoardPort, WardenBoardRead } from '../../../daemon/lib/index.ts';
import { boardOf, orphanView } from '../board-fixtures.ts';
import { enabled, harness, no, session, triageable } from '../sweep-harness.ts';
import { exactlyOneRequest, expectOwnerHeard, type Heard, none, OwnerSink, quietListOnly } from './owner-sink.ts';

/**
 * The owner-path checker, itself: it must SEE every path a Warden act can reach the owner by, with the buzz right, and
 * its three assertions must fail — naming what the owner heard — when they should. A checker that cannot fail proves
 * nothing, so each assertion is held to both outcomes. The buzz is read through the real Asks adapter, the same
 * contract `notice-ping.test.ts` holds (a notice buzzes exactly when its request says `ping`).
 */

const boardPort = (read: WardenBoardRead): WardenBoardPort => ({
  read: async () => read,
  focusCard: async () => undefined,
});

const heard = (over: Partial<Heard> = {}): Heard => ({
  path: 'list',
  key: 'warden:input-stuck',
  kind: 'warden:input-stuck',
  buzz: 'quiet',
  text: 'a ferret is stuck',
  ...over,
});

const sinkOf = (...entries: Heard[]): OwnerSink => {
  const sink = new OwnerSink();
  for (const entry of entries) sink.record(entry);
  return sink;
};

const listed = (): ListedNoticesStore => {
  const members = new Map<string, readonly string[]>();
  return {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
};

const raiseOf = (sessionId: string, over: Partial<WardenEscalationRaise> = {}): WardenEscalationRaise => ({
  sessionId,
  anomalyKind: 'sus_thinking',
  subjectKey: `${sessionId}|sus_thinking`,
  source: 'agent-raised',
  sourceRef: wardenEscalationSourceRef('sus_thinking'),
  title: 'Looks stuck',
  subject: `${sessionId} looks stuck thinking`,
  why: 'no transcript growth',
  premise: 'p',
  context: 'c',
  howToResolve: 'Look at it.',
  waitingSince: '2026-11-07T12:00:00.000Z',
  notice: true,
  ping: true,
  reason: 'needs_human',
  ...over,
});

describe('what the owner-path checker sees', () => {
  it('should see an escalation the sweep wrote to a ferret’s agenda, as a buzzing raise', async () => {
    // Arrange
    const sink = new OwnerSink();
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: false } }),
      fleet: [triageable('s1')],
      guard: [{ answers: { finished_on_purpose: no(0.42) } }],
    });

    // Act
    await subject.service.run({ force: false });
    sink.fromSweep(subject);
    sink.fromSweep(subject);

    // Assert: read twice, heard once.
    should(sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['raise', 'quota_reset_passed', 'buzz'],
    ]);
    should(sink.pushes).have.length(1);
  });

  it('should see the orphan list the sweep keeps, with its buzz unknown to the sweep’s own port', async () => {
    // Arrange: a card with nobody and no live lead to tell: the owner's list is all there is.
    const sink = new OwnerSink();
    const subject = harness({
      config: enabled(),
      fleet: [session({ id: 'worker', status: 'stopped' })],
      board: boardPort(boardOf(orphanView())),
    });

    // Act
    await subject.service.run({ force: false });
    sink.fromSweep(subject);

    // Assert
    should(sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([['list', 'warden:orphans', 'unknown']]);
    should(sink.pushes).be.empty();
  });

  it('should see a notice list through the machine agenda, buzzing only when its request says ping', async () => {
    // Arrange
    const sink = new OwnerSink();
    const agenda = sink.machineAgenda();
    const words = { subject: 's', why: 'w', howToResolve: 'h' };

    // Act
    await agenda.raiseOrUpdate('warden:input-stuck', { ...words, ping: true });
    await agenda.raiseOrUpdate('warden:auto-move-failed', words);
    await agenda.resolve('warden:auto-move-failed');

    // Assert: closing a notice does not un-buzz the phone.
    should(sink.heard.map(entry => [entry.key, entry.buzz])).eql([
      ['warden:input-stuck', 'buzz'],
      ['warden:auto-move-failed', 'quiet'],
    ]);
  });

  it('should count a re-worded notice as the same request, not a second one', async () => {
    // Arrange
    const sink = new OwnerSink();
    const agenda = sink.machineAgenda();

    // Act
    await agenda.raiseOrUpdate('warden:input-stuck', { subject: 'a b', why: 'w', howToResolve: 'h', ping: true });
    await agenda.raiseOrUpdate('warden:input-stuck', { subject: 'a', why: 'w', howToResolve: 'h', ping: true });

    // Assert
    should(sink.heard.map(entry => entry.text)).eql(['a']);
  });

  it('should see a move proposed to the owner', async () => {
    // Arrange
    const sink = new OwnerSink();
    const proposal: MoveProposal = {
      sessionId: 's1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'rate_limited',
      episode: 'r1',
    };

    // Act
    const outcome = await sink.proposeMove(proposal);

    // Assert
    should(outcome).equal('raised');
    should(sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['proposal', 'move:rate_limited', 'unknown'],
    ]);
  });

  it('should read the asks standing open in Asks, buzzing at the buzz line and not below it', async () => {
    // Arrange: the real Asks adapter raises one pinged and one quiet notice, and a pinged escalation on a ferret.
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const notices = agenda.machineNotices(listed());
    const words = { title: 't', subject: 's', why: 'w', howToResolve: 'h' };
    await notices.raiseOrUpdate('warden:input-stuck', { ...words, title: 'pinged', ping: true }, ['a']);
    await notices.raiseOrUpdate('warden:auto-move-failed', { ...words, title: 'quiet' }, ['b']);
    await agenda.raise('f1', raiseOf('f1'));
    const sink = new OwnerSink();

    // Act
    await sink.fromAsks(asks, ['ferret:f1']);

    // Assert
    should(sink.heard.map(entry => [entry.path, entry.text, entry.buzz]).toSorted()).eql(
      [
        ['ask', 'pinged', 'buzz'],
        ['ask', 'quiet', 'quiet'],
        ['ask', 'f1 looks stuck thinking', 'buzz'],
      ].toSorted(),
    );
    should(sink.pushes).have.length(2);
  });
});

describe('the owner-path assertions', () => {
  it('should accept nothing heard as none, and name what was heard when something was', () => {
    expectOwnerHeard(new OwnerSink(), none());
    should(() => expectOwnerHeard(sinkOf(heard()), none())).throw(
      /the owner should have heard nothing, but heard list:warden:input-stuck \[warden:input-stuck\] quiet “a ferret is stuck”/,
    );
  });

  it('should accept exactly one request of the named kind, however often it was re-worded', () => {
    expectOwnerHeard(
      sinkOf(heard({ buzz: 'buzz' }), heard({ text: 'reworded' })),
      exactlyOneRequest('warden:input-stuck'),
    );
  });

  it('should refuse no request, a second request, and one of another kind', () => {
    const one = exactlyOneRequest('warden:input-stuck');
    should(() => expectOwnerHeard(new OwnerSink(), one)).throw(
      /should have heard exactly one warden:input-stuck request, but heard nothing/,
    );
    should(() =>
      expectOwnerHeard(sinkOf(heard(), heard({ key: 'warden:orphans', kind: 'warden:orphans' })), one),
    ).throw(/exactly one warden:input-stuck request, but heard list:warden:input-stuck .*; list:warden:orphans/);
    should(() => expectOwnerHeard(sinkOf(heard({ kind: 'warden:orphans' })), one)).throw(
      /exactly one warden:input-stuck/,
    );
  });

  it('should accept only quiet list notices as the quiet list', () => {
    expectOwnerHeard(sinkOf(heard(), heard({ key: 'warden:orphans', kind: 'warden:orphans' })), quietListOnly());
  });

  it('should refuse an empty owner, a buzz, an unknown buzz and a request that is not a list as the quiet list', () => {
    should(() => expectOwnerHeard(new OwnerSink(), quietListOnly())).throw(/use none\(\) when nothing is expected/);
    should(() => expectOwnerHeard(sinkOf(heard({ buzz: 'buzz' })), quietListOnly())).throw(/the quiet list only/);
    should(() => expectOwnerHeard(sinkOf(heard({ buzz: 'unknown' })), quietListOnly())).throw(/the quiet list only/);
    should(() => expectOwnerHeard(sinkOf(heard({ path: 'raise' })), quietListOnly())).throw(/the quiet list only/);
  });
});
