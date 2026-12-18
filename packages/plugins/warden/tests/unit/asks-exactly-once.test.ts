import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { type WardenEscalationRaise, wardenEscalationSourceRef } from '../../daemon/lib/escalation.ts';
import { wardenAsks } from '../support/asks.ts';

const raiseOf = (sessionId: string): WardenEscalationRaise => ({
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
});

/** What a machine notice listed, kept in memory the way the state file keeps it on disk. */
const listed = (): ListedNoticesStore => {
  const members = new Map<string, readonly string[]>();
  return {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
};

const everyAsk = async (asks: ReturnType<typeof wardenAsks>['asks']) =>
  await findAll(asks, { in: 'machine', state: ['open', 'answered', 'dismissed', 'archived'] });

const wordsOf = (ids: string[]) => ({
  title: `${ids.join(',')} stuck`,
  subject: 's',
  why: 'w',
  howToResolve: 'h',
});

describe('a Warden notice is raised exactly once (Asks v2)', () => {
  it('should make ONE ask when the same flag is raised twice, at once, and by a restarted Warden', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const boot = () => new AsksWardenAgenda(asks, new NoticeEntries());

    // Act
    const together = await Promise.all([boot().raise('f1', raiseOf('f1')), boot().raise('f1', raiseOf('f1'))]);
    const again = await boot().raise('f1', raiseOf('f1'));

    // Assert — the second look sees the ask standing and writes nothing; the first two made one between them.
    should(together.filter(write => write === 'created').length).be.aboveOrEqual(1);
    should(again).equal('unchanged');
    should(await everyAsk(asks)).have.length(1);
  });

  it('should say a cause again after the owner closed it, once, and keep the closed ask closed', async () => {
    // Arrange
    const { asks, store } = wardenAsks();
    const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(listed());
    const words = { title: 'nelly is stuck', subject: 'one', why: 'the Enter never took', howToResolve: 'press Enter' };
    await notices.raiseOrUpdate('warden:input-stuck', words, ['nelly']);
    const [first] = await everyAsk(asks);
    await store.view('agenda').close(first?.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });

    // Act — the same member does not bring it back; a new one makes ONE new ask, and replaying that changes nothing.
    await notices.raiseOrUpdate('warden:input-stuck', words, ['nelly']);
    const quiet = (await everyAsk(asks)).length;
    await notices.raiseOrUpdate('warden:input-stuck', words, ['nelly', 'ryu']);
    await notices.raiseOrUpdate('warden:input-stuck', words, ['nelly', 'ryu']);
    const rows = await everyAsk(asks);

    // Assert
    should(quiet).equal(1);
    should(rows).have.length(2);
    should(rows.filter(row => row.state === 'open')).have.length(1);
    should(rows.find(row => row.id === first?.id)?.state).equal('dismissed');
  });

  it('should show the LAST wording while open when a member leaves, returns and leaves again (A, B, A)', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(listed());

    // Act
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a', 'b']), ['a', 'b']);
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a']), ['a']);
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a', 'b']), ['a', 'b']);
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a']), ['a']);
    const rows = await everyAsk(asks);

    // Assert — one ask, saying the last wording (not the replayed older one).
    should(rows).have.length(1);
    should(rows[0]?.title).equal('a stuck');
  });

  it('should raise a NEW ask when a member rejoins after the owner closed a re-worded notice', async () => {
    // Arrange
    const { asks, store } = wardenAsks();
    const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(listed());
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a', 'b']), ['a', 'b']);
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a']), ['a']);
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a', 'b']), ['a', 'b']);
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a']), ['a']);
    const [first] = await everyAsk(asks);
    await store.view('agenda').close(first?.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });

    // Act
    await notices.raiseOrUpdate('warden:input-stuck', wordsOf(['a', 'b']), ['a', 'b']);
    const rows = await everyAsk(asks);

    // Assert
    should(rows).have.length(2);
    should(rows.filter(row => row.state === 'open')).have.length(1);
    should(rows.find(row => row.state === 'open')?.title).equal('a,b stuck');
  });
});

describe('a move approval is withdrawn once the ferret moved by itself', () => {
  const proposal = (sessionId: string) =>
    ({
      sessionId,
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'rate_limited',
      episode: 'h1',
    }) as const;
  const words = { title: 'Move it?', why: 'w', recommendation: 'r', howToResolve: 'h' };

  it('should close that ferret’s open approval and leave other asks and other ferrets alone', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.proposeMove(proposal('f1'), words);
    await agenda.proposeMove(proposal('f2'), words);
    await agenda.raise('f1', raiseOf('f1'));

    // Act
    await agenda.withdrawMoveProposals('f1');

    // Assert: f1's approval is closed, f2's and f1's flag stand.
    const open = await findAll(asks, { in: 'machine', state: ['open'] });
    const keys = await Promise.all(open.map(async row => (await asks.show(row.id))?.raiseKey ?? ''));
    should(keys.filter(key => key.startsWith('warden-move.f1.'))).deepEqual([]);
    should(keys.filter(key => key.startsWith('warden-move.f2.'))).have.length(1);
    should(keys).have.length(2);
  });
});

describe('what Asks holds of the move approvals on a ferret', () => {
  const proposal = (episode: string, from = 'claude-a-wrapper') =>
    ({ sessionId: 'f1', from, to: 'claude-b-wrapper', trigger: 'verdict', episode }) as const;
  const words = { title: 'Move it?', why: 'w', recommendation: 'r', howToResolve: 'h' };
  const answer = async (
    w: ReturnType<typeof wardenAsks>,
    agenda: AsksWardenAgenda,
    effect: 'approve' | 'reject' | 'dismiss',
    by = 'host',
  ) => {
    const [row] = await findAll(w.asks, { in: 'ferret:f1', state: ['open'] });
    if (row === undefined) throw new Error('nothing is open to answer');
    await w.store.view('asks').answer(row.id as never, { effect }, { requestId: `r-${effect}-${by}`, by });
    return agenda;
  };

  it('should count an open approval, and see no No while nobody answered it', async () => {
    // Arrange
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);

    // Act
    const seen = await agenda.moveApprovals('f1', 'claude-a-wrapper');

    // Assert
    should(seen).deepEqual({ open: 1, rejected: false });
  });

  it('should read the owner’s Reject — a day later and from any raise time when no start is given', async () => {
    // Arrange
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'reject');

    // Act
    const seen = await agenda.moveApprovals('f1', 'claude-a-wrapper');
    const later = await agenda.moveApprovals('f1', 'claude-a-wrapper', 0);

    // Assert
    should(seen).deepEqual({ open: 0, rejected: true });
    should(later.rejected).be.true();
  });

  it('should ignore a No raised before the start it is asked from, another login’s, and an Approve', async () => {
    // Arrange: a Reject about login a (old), an Approve about login c, a Reject about login c.
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'reject');
    await agenda.proposeMove(proposal('h2', 'claude-c-wrapper'), words);
    await answer(w, agenda, 'approve');

    // Act
    const old = await agenda.moveApprovals('f1', 'claude-a-wrapper', Date.now() + 60_000);
    const approved = await agenda.moveApprovals('f1', 'claude-c-wrapper');
    const other = await agenda.moveApprovals('f2', 'claude-a-wrapper');

    // Assert
    should(old).deepEqual({ open: 0, rejected: false });
    should(approved).deepEqual({ open: 0, rejected: false });
    should(other).deepEqual({ open: 0, rejected: false });
  });

  it('should read the owner clearing an approval as a No, and the Warden’s own withdrawal as none', async () => {
    // Arrange: one cleared by the owner (a Dismiss answer), one the Warden withdrew.
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await agenda.withdrawMoveProposals('f1');
    const withdrawn = await agenda.moveApprovals('f1', 'claude-a-wrapper');
    await agenda.proposeMove(proposal('h2'), words);
    await answer(w, agenda, 'dismiss');

    // Act
    const dismissed = await agenda.moveApprovals('f1', 'claude-a-wrapper');

    // Assert
    should(withdrawn).deepEqual({ open: 0, rejected: false });
    should(dismissed.rejected).be.true();
  });

  it('should not take another caller’s answer for the owner’s No', async () => {
    // Arrange
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'reject', 'some-lead').catch(() => undefined);

    // Act
    const seen = await agenda.moveApprovals('f1', 'claude-a-wrapper');

    // Assert: a lead's Reject is refused by Asks or is not the owner's; either way no No is read.
    should(seen.rejected).be.false();
  });
});
