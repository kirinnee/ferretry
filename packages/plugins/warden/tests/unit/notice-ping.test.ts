import { describe, it } from 'bun:test';
import should from 'should';
import { NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { type WardenEscalationRaise, wardenEscalationSourceRef } from '../../daemon/lib/escalation.ts';
import { wardenAsks } from '../support/asks.ts';

/**
 * A Warden notice buzzes the phone exactly when its request says `ping`: Asks reads the buzz off the notice's urgency
 * (`NOTICE_BUZZ_URGENCY`), and Access buzzes once per ask id, so a standing re-word (same ask) never buzzes twice.
 */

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

const listed = (): ListedNoticesStore => {
  const members = new Map<string, readonly string[]>();
  return {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
};

const open = async (asks: ReturnType<typeof wardenAsks>['asks']) =>
  await findAll(asks, { in: 'machine', state: ['open'] });
const openOnFerret = async (asks: ReturnType<typeof wardenAsks>['asks'], ferret: string) =>
  await findAll(asks, { in: `ferret:${ferret}`, state: ['open'] });

const words = (title: string) => ({ title, subject: 's', why: 'w', howToResolve: 'h' });

describe('a Warden notice buzzes only when it says ping', () => {
  it('should raise a pinged escalation at the buzz line', async () => {
    const { asks } = wardenAsks();
    await new AsksWardenAgenda(asks, new NoticeEntries()).raise('f1', raiseOf('f1'));
    const [ask] = await openOnFerret(asks, 'f1');
    should(ask?.urgency).equal(NOTICE_BUZZ_URGENCY);
  });

  it('should raise an escalation without ping below the buzz line', async () => {
    const { asks } = wardenAsks();
    const { ping: _ping, ...quiet } = raiseOf('f1');
    await new AsksWardenAgenda(asks, new NoticeEntries()).raise('f1', quiet as WardenEscalationRaise);
    const [ask] = await openOnFerret(asks, 'f1');
    should(ask?.urgency).be.below(NOTICE_BUZZ_URGENCY);
  });

  it('should raise a plain ferret notice quietly, and buzz it when it asks to', async () => {
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const base = { subject: 's', why: 'w', howToResolve: 'h', context: 'c' };
    await agenda.notice('f1', { ...base, sourceRef: 'warden-revive-breaker' });
    await agenda.noticeOutcome('f2', { ...base, sourceRef: 'warden-revive-breaker', ping: true });
    should((await openOnFerret(asks, 'f1'))[0]?.urgency).be.below(NOTICE_BUZZ_URGENCY);
    should((await openOnFerret(asks, 'f2'))[0]?.urgency).equal(NOTICE_BUZZ_URGENCY);
  });

  it('should raise a machine notice at the line only when it is pinged (a quiet auto-move failure stays below it)', async () => {
    const { asks } = wardenAsks();
    const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(listed());
    await notices.raiseOrUpdate('warden:input-stuck', { ...words('pinged'), ping: true }, ['a']);
    await notices.raiseOrUpdate('warden:auto-move-failed', words('quiet'), ['b']);
    const rows = await open(asks);
    should(rows.find(row => row.title === 'pinged')?.urgency).equal(NOTICE_BUZZ_URGENCY);
    should(rows.find(row => row.title === 'quiet')?.urgency).be.below(NOTICE_BUZZ_URGENCY);
  });

  it('should list the orphans quietly: a card whose lead can be told is told there, so the phone is never buzzed for it', async () => {
    const { asks } = wardenAsks();
    await new AsksWardenAgenda(asks, new NoticeEntries()).standingOrphans(
      { subject: 'A task has nobody working on it', why: 'w', howToResolve: 'h', context: 'c' },
      true,
    );
    should((await open(asks))[0]?.urgency).be.below(NOTICE_BUZZ_URGENCY);
  });

  it('should re-word a standing pinged notice in the SAME ask, so the phone is buzzed once', async () => {
    const { asks } = wardenAsks();
    const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(listed());
    await notices.raiseOrUpdate('warden:input-stuck', { ...words('a b'), ping: true }, ['a', 'b']);
    const [first] = await open(asks);
    await notices.raiseOrUpdate('warden:input-stuck', { ...words('a'), ping: true }, ['a']);
    const rows = await open(asks);
    should(rows).have.length(1);
    should(rows[0]?.id).equal(first?.id);
    should(rows[0]?.title).equal('a');
    should(rows[0]?.urgency).equal(NOTICE_BUZZ_URGENCY);
  });
});
