import { expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import { MachineLoadGuard } from '../../../../core/kernel/host/lib/machine-load-guard.ts';
import { NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { MACHINE_READING_REF, MachineReadingNotice } from '../../daemon/lib/machine-load-notice.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { wardenAsks } from '../support/asks.ts';

const unknown: MachineHold = { shedOptional: true, holdStarts: false, reason: 'unknown' };
const healthy: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };

test('an unsupported platform memory counter neither raises nor preserves a missing-reading notice', async () => {
  const guard = new MachineLoadGuard();
  let raised = 0,
    resolved = 0;
  const notice = new MachineReadingNotice({
    raiseOrUpdate: async () => {
      raised++;
    },
    resolve: async () => {
      resolved++;
    },
  });
  const unsupported = { loadPerCpu: 0, daemonRssBytes: 1 };
  await notice.sync(guard.sample(0, 0, unsupported));
  expect(raised).toBe(0);
  await notice.sync(guard.sample(1000, 0, undefined));
  expect(raised).toBe(1);
  await notice.sync(guard.sample(2000, 0, unsupported));
  expect(resolved).toBe(2);
});

test('the actual agenda raises one quiet notice and a restarted healthy sampler clears it', async () => {
  const { asks, store } = wardenAsks();
  const members = new Map<string, readonly string[]>();
  const listed: ListedNoticesStore = {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
  const boot = () => new MachineReadingNotice(new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(listed));
  const open = () => findAll(asks, { in: 'machine', state: ['open'] });
  await boot().sync(unknown);
  const [first] = await open();
  expect(first).toBeDefined();
  expect(first?.urgency).toBeLessThan(NOTICE_BUZZ_URGENCY);
  await boot().sync(unknown);
  expect(await open()).toHaveLength(1);
  await boot().sync(healthy);
  expect(await open()).toHaveLength(0);
  await boot().sync(unknown);
  const [second] = await open();
  expect(second).toBeDefined();
  expect(second?.id).not.toBe(first?.id);
  await store.view('agenda').close(second?.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });
  await boot().sync(unknown);
  expect(await open()).toHaveLength(0);
  await boot().sync(healthy);
  await boot().sync(unknown);
  expect(await open()).toHaveLength(1);
});

test('one quiet missing-reading notice is raised per episode and clears on recovery', async () => {
  const raised: unknown[] = [];
  const resolved: string[] = [];
  const notices = new MachineReadingNotice({
    raiseOrUpdate: async (ref, request) => {
      raised.push({ ref, request });
    },
    resolve: async ref => {
      resolved.push(ref);
    },
  });
  await notices.sync(undefined);
  expect(resolved).toHaveLength(0);
  await notices.sync(healthy);
  expect(resolved).toEqual([MACHINE_READING_REF]);
  expect(raised).toHaveLength(0);
  await notices.sync(unknown);
  await notices.sync(unknown);
  expect(raised).toHaveLength(1);
  expect(raised[0]).toMatchObject({ ref: MACHINE_READING_REF, request: { notice: true } });
  expect(raised[0]).not.toMatchObject({ request: { ping: true } });
  await notices.sync(healthy);
  await notices.sync(healthy);
  expect(resolved).toEqual([MACHINE_READING_REF, MACHINE_READING_REF]);
  await notices.sync(unknown);
  expect(raised).toHaveLength(2);
});

test('a refused notice write or clear is retried instead of being marked as delivered', async () => {
  let fail = true;
  let writes = 0;
  let clears = 0;
  const notices = new MachineReadingNotice({
    raiseOrUpdate: async () => {
      writes += 1;
      if (fail) throw new Error('store unavailable');
    },
    resolve: async () => {
      clears += 1;
      if (fail) throw new Error('store unavailable');
    },
  });
  await expect(notices.sync(unknown)).rejects.toThrow('store unavailable');
  fail = false;
  await notices.sync(unknown);
  expect(writes).toBe(2);
  fail = true;
  await expect(notices.sync(healthy)).rejects.toThrow('store unavailable');
  fail = false;
  await notices.sync(healthy);
  expect(clears).toBe(2);
});

test('a raise that fails after it landed is still cleared when the reading returns', async () => {
  const standing = new Set<string>();
  let failAfterLanding = false;
  const notices = new MachineReadingNotice({
    raiseOrUpdate: async ref => {
      standing.add(ref);
      if (failAfterLanding) throw new Error('the listed members could not be written');
    },
    resolve: async ref => void standing.delete(ref),
  });
  await notices.sync(healthy);
  failAfterLanding = true;
  await expect(notices.sync(unknown)).rejects.toThrow('could not be written');
  expect(standing.size).toBe(1);
  await notices.sync(healthy);
  expect(standing.size).toBe(0);
});

test('a known full disk does not resolve the missing CPU or memory reading notice', async () => {
  let raised = 0,
    resolved = 0;
  const notice = new MachineReadingNotice({
    raiseOrUpdate: async () => {
      raised++;
    },
    resolve: async () => {
      resolved++;
    },
  });
  await notice.sync(unknown);
  await notice.sync({ shedOptional: true, holdStarts: true, reason: 'disk', pressureMissing: true });
  expect(raised).toBe(1);
  expect(resolved).toBe(0);
  await notice.sync({ shedOptional: true, holdStarts: true, reason: 'disk' });
  expect(resolved).toBe(1);
});
