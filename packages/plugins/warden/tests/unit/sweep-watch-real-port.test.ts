import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { SWEEP_QUIET_MS, SweepPulse, SweepWatch } from '../../daemon/lib/sweep-watch.ts';
import { wardenAsks } from '../support/asks.ts';

/** The sweep-stuck notice through the REAL Asks port: how many notices a hang opens, whatever order the writes and closes came in. */

function world() {
  const { asks } = wardenAsks();
  const fail = { listedWrite: false };
  const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices({
    read: async () => new Set<string>(),
    write: async () => {
      if (fail.listedWrite) throw new Error('the listed-state write was refused');
    },
    forget: async () => undefined,
  });
  const clock = { mono: 1_000, wall: Date.parse('2026-12-21T22:00:00.000Z') };
  const pulse = new SweepPulse(() => clock.mono);
  const watch = new SweepWatch({
    pulse,
    notices,
    armed: () => true,
    nowMs: () => clock.wall,
    after: () => () => undefined,
    journal: () => undefined,
  });
  const everyNotice = async () =>
    await findAll(asks, { in: 'machine', state: ['open', 'answered', 'dismissed', 'archived'] });
  const open = async () => await findAll(asks, { in: 'machine', state: ['open'] });
  const closeAll = async (): Promise<void> => {
    for (const ask of await open()) await asks.close(ask.id, { reason: 'dismissed' }, { requestId: `owner-${ask.id}` });
  };
  const hang = (): void => {
    pulse.begin();
    clock.mono += SWEEP_QUIET_MS;
    clock.wall += SWEEP_QUIET_MS;
  };
  return { watch, pulse, fail, everyNotice, open, closeAll, hang };
}

describe('the sweep-stuck notice through the real Asks port', () => {
  it('should open ONE notice for a hang when Asks committed it but the bookkeeping rejected and the first was closed before the retry', async () => {
    const w = world();
    w.hang();
    w.fail.listedWrite = true;
    await w.watch.look();
    await w.closeAll();
    w.fail.listedWrite = false;
    await w.watch.look();
    await w.watch.look();
    should(await w.everyNotice()).have.length(1);
    should(await w.open()).have.length(0);
  });

  it('should open a new notice for a LATER hang, and close it at the next completed sweep', async () => {
    const w = world();
    w.hang();
    await w.watch.look();
    should(await w.open()).have.length(1);
    w.pulse.end(true);
    await w.watch.look();
    should(await w.open()).have.length(0);
    w.hang();
    await w.watch.look();
    should(await w.open()).have.length(1);
    should(await w.everyNotice()).have.length(2);
    w.pulse.end(true);
    await w.watch.look();
    should(await w.open()).have.length(0);
  });
});

describe('a retry of the same hang whose words moved (the quiet minutes grew)', () => {
  it('should be answered with the ask the key already holds, not refused, and open no second notice', async () => {
    const { asks } = wardenAsks();
    const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices({
      read: async () => new Set<string>(),
      write: async () => undefined,
      forget: async () => undefined,
    });
    const words = (minutes: number) => ({
      title: 'Warden has made no progress',
      subject: `Warden has made no progress for ${minutes} min.`,
      why: 'A Warden sweep has not finished a single step.',
      howToResolve: 'Restart the daemon if it stays stuck.',
      notice: true as const,
    });
    await notices.raiseOnce('warden:sweep-stuck', words(5), '1.0');
    await notices.raiseOnce('warden:sweep-stuck', words(6), '1.0');
    should(await findAll(asks, { in: 'machine', state: ['open', 'answered', 'dismissed', 'archived'] })).have.length(1);
  });
});
