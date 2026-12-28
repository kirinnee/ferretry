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
    should(seen.open).equal(1);
    should(seen.rejected).be.false();
    should(seen.approval?.askId).match(/^A/);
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
    should(seen.open).equal(0);
    should(seen.rejected).be.true();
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

  it('should read an archived owner rejection by exact identity and original raise time', async () => {
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'reject');
    const row = [...w.store.asks.values()][0];
    if (row === undefined) throw new Error('missing ask');
    w.store.asks.set(row.full.id, { ...row, full: { ...row.full, state: 'archived' } });
    const seen = await agenda.moveApprovals('f1', 'claude-a-wrapper', 0, row.full.id);
    should(seen.rejected).be.true();
    should(seen.approval?.askId).equal(row.full.id);
    should(seen.approval?.at).equal(row.full.at);
    const laterStay = await agenda.moveApprovals('f1', 'claude-a-wrapper', Date.parse(row.full.at) + 1);
    should(laterStay).deepEqual({ open: 0, rejected: false });
  });

  it('should read an owner Dismiss answer as a veto', async () => {
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'dismiss');
    should((await agenda.moveApprovals('f1', 'claude-a-wrapper')).rejected).be.true();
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

  it('should recover an archived owner answer from its stored answer and actor when no answer feed remains', async () => {
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'reject');
    w.store.answers.length = 0;
    should((await agenda.moveApprovals('f1', 'claude-a-wrapper')).rejected).be.true();
  });

  for (const reason of ['dismissed', 'withdrawn'] as const)
    it(`should hold an unknown Clear actor, but recognize an old raiser withdrawal: ${reason}`, async () => {
      const w = wardenAsks();
      const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
      await agenda.proposeMove(proposal('h1'), words);
      const [row] = [...w.store.asks.values()];
      if (row === undefined) throw new Error('missing ask');
      await w.asks.close(row.full.id, { reason }, { requestId: 'old-close' });
      const result = await agenda.moveApprovals('f1', 'claude-a-wrapper').catch((error: Error) => error);
      if (reason === 'dismissed') should(result).be.instanceOf(Error);
      else should(result).deepEqual({ open: 0, rejected: false });
    });

  for (const fault of ['missing', 'identity', 'time', 'answers', 'stored-answer'] as const)
    it(`should refuse an ambiguous approval read: ${fault}`, async () => {
      const w = wardenAsks();
      const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
      await agenda.proposeMove(proposal('h1'), words);
      await answer(w, agenda, 'reject');
      const [row] = [...w.store.asks.values()];
      if (row === undefined) throw new Error('missing ask');
      if (fault === 'missing') w.store.asks.delete(row.full.id);
      if (fault === 'time')
        w.store.asks.set(row.full.id, { ...row, full: { ...row.full, at: 'bad' as typeof row.full.at } });
      if (fault === 'answers') w.store.answers.push(w.store.answers[0]!);
      if (fault === 'stored-answer') {
        w.store.answers.length = 0;
        w.store.asks.set(row.full.id, { ...row, full: { ...row.full, answer: { effect: 'unknown' } } });
      }
      const result = await agenda
        .moveApprovals('f1', fault === 'identity' ? 'wrong-login' : 'claude-a-wrapper', 0, row.full.id)
        .catch((error: Error) => error);
      should(result).be.instanceOf(Error);
    });
  it('should return the latest owner No even when the older card was answered last', async () => {
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('first'), words);
    const [first] = await everyAsk(w.asks);
    await agenda.proposeMove(proposal('second'), words);
    const second = (await everyAsk(w.asks)).find(row => row.id !== first!.id)!;
    await w.store.view('asks').answer(second.id, { effect: 'reject' }, { requestId: 'second-no', by: 'host' });
    await w.store.view('asks').answer(first!.id, { effect: 'reject' }, { requestId: 'first-no-later', by: 'host' });
    should((await agenda.moveApprovals('f1', 'claude-a-wrapper')).approval?.askId).equal(first!.id);
  });

  it('should refuse a stored owner rejection whose answer time is unreadable', async () => {
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await answer(w, agenda, 'reject');
    w.store.answers.length = 0;
    const [row] = [...w.store.asks.values()];
    w.store.asks.set(row!.full.id, { ...row!, full: { ...row!.full, closedAt: undefined } });
    should(await agenda.moveApprovals('f1', 'claude-a-wrapper').catch(error => error)).be.instanceOf(Error);
  });
});

describe('the owner’s Yes to a move, read from the closed ask, and the question that follows a Yes that ran out', () => {
  const proposal = (episode: string) =>
    ({ sessionId: 'f1', from: 'claude-a-wrapper', to: 'claude-b-wrapper', trigger: 'rate_limited', episode }) as const;
  const words = { title: 'Move it?', why: 'w', recommendation: 'r', howToResolve: 'h' };
  const yes = async (w: ReturnType<typeof wardenAsks>, effect: 'approve' | 'reject', by = 'host') => {
    const [row] = await findAll(w.asks, { in: 'ferret:f1', state: ['open'] });
    if (row === undefined) throw new Error('nothing is open to answer');
    await w.store.view('asks').answer(row.id as never, { effect }, { requestId: `r-${effect}-${by}`, by });
    return row.id;
  };

  it('should read the ONE answered Yes of this exact ask as the Yes being carried out, with the key that names the move', async () => {
    // Arrange
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    const id = await yes(w, 'approve');

    // Act
    const seen = await agenda.moveApprovals('f1', 'claude-a-wrapper', 0, id);

    // Assert: closed, so no open approval; the Yes is named by its key
    should(seen.open).equal(0);
    should(seen.answeredYes?.askId).equal(id);
    should(seen.answeredYes?.raiseKey).containEql('f1');
    should(seen.answeredYes?.raiseKey).containEql('claude-b-wrapper');
  });

  it('should not read a Reject, or an ask nobody answered, or a list without an ask id, as a Yes being carried out', async () => {
    // Arrange
    const rejected = wardenAsks();
    const agenda = new AsksWardenAgenda(rejected.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    const id = await yes(rejected, 'reject');
    const quiet = wardenAsks();
    const open = new AsksWardenAgenda(quiet.asks, new NoticeEntries());
    await open.proposeMove(proposal('h1'), words);
    const [row] = await findAll(quiet.asks, { in: 'ferret:f1', state: ['open'] });

    // Act / Assert
    should((await agenda.moveApprovals('f1', 'claude-a-wrapper', 0, id)).answeredYes).be.undefined();
    should((await open.moveApprovals('f1', 'claude-a-wrapper', 0, row?.id)).answeredYes).be.undefined();
    const accepted = wardenAsks();
    const again = new AsksWardenAgenda(accepted.asks, new NoticeEntries());
    await again.proposeMove(proposal('h1'), words);
    await yes(accepted, 'approve');
    should((await again.moveApprovals('f1', 'claude-a-wrapper')).answeredYes).be.undefined();
  });

  it('should find the OLD closed ask for the same key, and a NEW open question for the key with a counter behind it', async () => {
    // Arrange: a Yes was given and ran out
    const w = wardenAsks();
    const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
    await agenda.proposeMove(proposal('h1'), words);
    await yes(w, 'approve');

    // Act: the same key again says "no new ask"; the counted key is a new open question
    await agenda.proposeMove(proposal('h1'), words);
    const same = await agenda.moveApprovals('f1', 'claude-a-wrapper');
    await agenda.proposeMove(proposal('h1-w1'), words);
    const fresh = await agenda.moveApprovals('f1', 'claude-a-wrapper');

    // Assert
    should(same.open).equal(0);
    should(fresh.open).equal(1);
    should(fresh.approval?.raiseKey).containEql('h1-w1');
  });
});
