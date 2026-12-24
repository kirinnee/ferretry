import { describe, expect, test } from 'bun:test';
import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import {
  MACHINE_PRESSURE_END_AFTER_MS,
  MACHINE_PRESSURE_START_AFTER_MS,
  MachinePressureNotice,
} from '../../daemon/lib/machine-pressure-notice.ts';
import { wardenAsks } from '../support/asks.ts';

/**
 * A disk or memory notice needs the OWNER (free space), so it is an ask that waits on them, and the Warden can read its
 * own open notices back — the two facts every surface (Agenda, the Warden page, the Home strip) is built on.
 */
const held: MachineHold = { shedOptional: true, holdStarts: true, reason: 'disk' };
const healthy: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const fullDisk: MachineStrain = { disk: 0.03 };

function rig() {
  const { asks } = wardenAsks();
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  const members = new Map<string, readonly string[]>();
  const store: ListedNoticesStore = {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
  let now = 1_000_000;
  const notice = new MachinePressureNotice({
    notices: agenda.machineNotices(store),
    index: store,
    armed: async () => true,
    nowMs: () => now,
  });
  return {
    asks,
    agenda,
    notice,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('a disk-pressure notice, read back from Asks', () => {
  test('should wait on the owner as a need, not rest as an update', async () => {
    const w = rig();
    await w.notice.sync(held, fullDisk);
    w.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await w.notice.sync(held, fullDisk);
    const waiting = await findAll(w.asks, { in: 'me', state: ['open'] });
    expect(waiting.map(row => [row.type, row.waiting])).toEqual([['task', 'owner']]);
  });

  test('should be listed among the Warden’s open notices while it stands, and gone once it closes', async () => {
    const w = rig();
    expect(await w.agenda.openMachineNotices()).toEqual([]);
    await w.notice.sync(held, fullDisk);
    w.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await w.notice.sync(held, fullDisk);
    const open = await w.agenda.openMachineNotices();
    expect(open).toHaveLength(1);
    expect(open[0]?.title).toContain('disk is nearly full');
    expect(open[0]?.why).toContain('holding new automatic ferret starts');

    await w.notice.sync(healthy, {});
    w.advance(MACHINE_PRESSURE_END_AFTER_MS);
    await w.notice.sync(healthy, {});
    expect(await w.agenda.openMachineNotices()).toEqual([]);
  });

  test('should say which open notices wait on the owner: the pressure task does, a plain notice does not', async () => {
    const w = rig();
    await w.notice.sync(held, fullDisk);
    w.advance(MACHINE_PRESSURE_START_AFTER_MS);
    await w.notice.sync(held, fullDisk);
    await w.asks.raise(
      {
        kind: 'notice',
        title: 'Warden on Jul 30',
        why: 'a day line',
        howToResolve: 'Nothing to answer.',
        raisedBy: 'daemon',
        about: { kind: 'machine' },
      },
      { requestId: 'daily-1', raiseKey: 'warden:daily-line:2026-07-30' as never },
    );
    const open = await w.agenda.openMachineNotices();
    expect(open.map(each => [each.title.slice(0, 8), each.needsOwner]).sort()).toEqual([
      ['The disk', true],
      ['Warden o', false],
    ]);
  });

  test('should not list a ferret’s own notice, or another raiser’s ask, as a machine notice', async () => {
    const w = rig();
    await w.agenda.notice('f1', {
      sourceRef: 'warden:ask:sus_thinking',
      subject: 's',
      why: 'w',
      howToResolve: 'h',
      context: 'c',
    });
    expect(await w.agenda.openMachineNotices()).toEqual([]);
  });
});
