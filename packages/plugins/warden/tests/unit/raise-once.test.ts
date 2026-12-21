import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { wardenAsks } from '../support/asks.ts';

const words: MachineRaise = {
  title: 'Warden on Dec 19',
  subject: 'Dec 19: Warden nudged 1.',
  why: 'w',
  howToResolve: 'h',
  notice: true,
};

describe('a machine notice raised once, for life', () => {
  it('should be ONE ask however often it is raised, and never a second after the owner closed it', async () => {
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.raiseOnce('warden:daily-line:2026-12-19', words);
    await agenda.raiseOnce('warden:daily-line:2026-12-19', words);
    const open = await findAll(asks, { in: 'machine', state: ['open'] });
    should(open).have.length(1);
    await asks.close(open[0]!.id, { reason: 'dismissed' }, { requestId: 'owner-close-1' });
    await agenda.raiseOnce('warden:daily-line:2026-12-19', words);
    should(await findAll(asks, { in: 'machine', state: ['open'] })).have.length(0);
    should(await findAll(asks, { in: 'machine', state: ['open', 'dismissed'] })).have.length(1);
  });

  it('should say nothing a second time when the same key comes back with other words, and not mistake it for a replay', async () => {
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.raiseOnce('warden:daily-line:2026-12-19', words);
    await agenda.raiseOnce('warden:daily-line:2026-12-19', {
      ...words,
      title: 'Warden on Dec 19, again',
      subject: 'Dec 19: Warden nudged 2.',
    });
    const all = await findAll(asks, { in: 'machine', state: ['open', 'dismissed'] });
    should(all).have.length(1);
    should(all[0]?.title).equal('Warden on Dec 19');
  });

  it('should be a separate ask for another day', async () => {
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.raiseOnce('warden:daily-line:2026-12-19', words);
    await agenda.raiseOnce('warden:daily-line:2026-12-20', words);
    should(await findAll(asks, { in: 'machine', state: ['open'] })).have.length(2);
  });
});
