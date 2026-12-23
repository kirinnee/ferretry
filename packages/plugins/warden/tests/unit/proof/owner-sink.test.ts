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
import type { WardenFleetSession } from '../../../daemon/lib/index.ts';
import { credential, facts, runtime, tool } from '../../support/pack.ts';
import {
  type AutoMoveBasePorts,
  exactlyOneRequest,
  expectOwnerHeard,
  type Heard,
  none,
  OwnerSink,
  quietListOnly,
  runProofTest,
} from './owner-sink.ts';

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

const limited = (): WardenFleetSession => {
  const view = session({ id: 's1', status: 'rate_limited', state: { quota: { resetAt: Date.parse('2099-01-01') } } });
  return { ...view, config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude' } };
};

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
  sink.orphansSynced(undefined);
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
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: false } }),
      fleet: [triageable('s1')],
      guard: [{ answers: { finished_on_purpose: no(0.42) } }],
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert: raised on two sweeps, heard once.
    should(subject.sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['raise', 'quota_reset_passed', 'buzz'],
    ]);
    should(subject.sink.pushes).have.length(1);
  });

  it('should see the orphan list the sweep keeps, which always pings', async () => {
    // Arrange: a card with nobody and no live lead to tell: the owner's list is all there is.
    const subject = harness({
      config: enabled(),
      fleet: [session({ id: 'worker', status: 'stopped' })],
      board: boardPort(boardOf(orphanView())),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['list', 'warden:orphans', 'buzz'],
    ]);
  });

  it('should hear nothing of a refused raise, and count the call as a read', () => {
    // Arrange
    const sink = new OwnerSink();

    // Act
    sink.raised('s1', raiseOf('s1'), 'rejected');

    // Assert
    should(sink.heard).be.empty();
    should(sink.reads).equal(1);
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
      ['proposal', 'move:rate_limited', 'buzz'],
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

  it('should still hear a notice that buzzed and was then closed', async () => {
    // Arrange: the real Asks adapter raises a pinged notice, then the cause clears and the notice is closed.
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const notices = agenda.machineNotices(listed());
    await notices.raiseOrUpdate(
      'warden:input-stuck',
      { title: 'pinged', subject: 's', why: 'w', howToResolve: 'h', ping: true },
      ['a'],
    );
    await notices.resolve('warden:input-stuck', 'cleared');
    const sink = new OwnerSink();

    // Act
    await sink.fromAsks(asks);

    // Assert: the phone buzzed, whatever state the ask is in now.
    should(sink.heard.map(entry => [entry.text, entry.buzz])).eql([['pinged', 'buzz']]);
  });
});

/** The auto-move base ports, with NO login to move a limited ferret to: it is held, and the owner told. */
const moverOver = (options: { readonly broken?: boolean } = {}): AutoMoveBasePorts => {
  let memory: unknown;
  return {
    approvals: async () => ({ open: 0, rejected: false }),
    facts: async () => {
      if (options.broken === true) throw new Error('the fleet could not be read');
      return facts({
        runtimes: [runtime('claude-a')],
        credentials: [credential('claude-a-login')],
        tools: [tool('claude', true)],
      });
    },
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async () => undefined,
    resume: async () => undefined,
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async () => 'claude-a-wrapper',
    ledger: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    emit: async () => undefined,
    journal: { record: () => undefined },
  };
};

describe('the ports the sink hands the services', () => {
  it('should hear the quiet notice of a move that was held, where a silent stub heard nothing', async () => {
    // Arrange: no login can take the ferret, so the mover holds it and tells the owner on its notice port.
    const sink = new OwnerSink();
    const subject = harness({ config: enabled(), fleet: [limited()], autoMove: moverOver(), sink });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['list', 'warden:auto-move-failed', 'quiet'],
    ]);
  });

  it('should hear the failed-list item of a move that errored, which buzzes unless the service says quiet', async () => {
    // Arrange: the fleet's facts cannot be read, an unexpected failure: the mover lists the ferret on the failed item.
    const sink = new OwnerSink();
    const subject = harness({
      config: enabled(),
      fleet: [limited()],
      autoMove: moverOver({ broken: true }),
      sink,
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['list', 'warden:auto-move-failed', 'buzz'],
    ]);
  });

  it('should record a failed move as quiet when the service says quiet, and a notice from the revive service as quiet', async () => {
    // Arrange
    const sink = new OwnerSink();
    const moverPorts = sink.autoMovePorts({
      approvals: async () => ({ open: 0, rejected: false }),
      facts: async () => facts({}),
      ownerHold: async () => undefined,
      blockingJobs: async () => [],
      stopJobs: async () => ({ stopped: [], survivors: [] }),
      move: async () => undefined,
      resume: async () => undefined,
      launchOf: async () => ({ model: 'exact-model' }),
      agentOf: async () => undefined,
      ledger: { read: async () => undefined, write: async () => undefined },
      emit: async () => undefined,
      journal: { record: () => undefined },
    });
    const revive = sink.revivePorts({
      events: { record: () => undefined } as never,
      resume: async () => ({ ok: true }) as never,
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async () => undefined,
      journal: { record: () => undefined },
    });

    // Act
    await moverPorts.failed?.('s1', 'it is mid-turn', true);
    await revive.notifyOwner({ kind: 'breaker', sessionId: 's2', title: 'paused', subject: 'revives', why: 'w' });
    await revive.notifyOwner({ kind: 'cap', sessionId: 's3', title: 'capped', subject: 'one ferret', why: 'w' });

    // Assert
    should(sink.heard.map(entry => [entry.path, entry.kind, entry.buzz])).eql([
      ['list', 'warden:auto-move-failed', 'quiet'],
      ['raise', 'warden-revive-breaker', 'quiet'],
      ['raise', 'warden-revive-cap', 'quiet'],
    ]);
  });
});

describe('the owner-path assertions', () => {
  it('should accept nothing heard as none, and name what was heard when something was', () => {
    expectOwnerHeard(sinkOf(), none());
    should(() => expectOwnerHeard(sinkOf(heard()), none())).throw(
      /the owner should have heard nothing, but heard list:warden:input-stuck \[warden:input-stuck\] quiet “a ferret is stuck”/,
    );
  });

  it('should refuse none on a sink nothing was read into, because silence from an unwired checker proves nothing', () => {
    should(() => expectOwnerHeard(new OwnerSink(), none())).throw(/never read into/);
    should(() => expectOwnerHeard({ sink: new OwnerSink(), tally: { sweeps: 1, asserted: 0 } }, none())).throw(
      /never read into/,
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

describe('a proof test', () => {
  it('should fail when its body ends without asking who the owner heard', async () => {
    await runProofTest('asks nothing', async () => {
      // A body that does its work and forgets the last line.
    }).then(
      () => {
        throw new Error('should have failed');
      },
      (error: unknown) => {
        should(String(error)).match(/asks nothing: the test ended without asserting who the owner heard/);
      },
    );
  });

  it('should pass once it asks, and not leak the question into the next test', async () => {
    await runProofTest('asks', () => expectOwnerHeard(sinkOf(), none()));
    await should(runProofTest('forgets', () => undefined)).rejected();
  });

  it('should fail with the owner’s own words when the answer is wrong, not with the missing-question error', async () => {
    await should(runProofTest('wrong', () => expectOwnerHeard(sinkOf(heard()), none()))).rejectedWith(
      /should have heard nothing/,
    );
  });
});
