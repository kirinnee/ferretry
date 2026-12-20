import { expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import { MACHINE_READING_REF, MachineReadingNotice } from '../../daemon/lib/machine-load-notice.ts';

const unknown: MachineHold = { shedOptional: true, holdStarts: false, reason: 'unknown' };
const healthy: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };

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
  await notices.sync(healthy);
  expect(raised).toHaveLength(0);
  await notices.sync(unknown);
  await notices.sync(unknown);
  expect(raised).toHaveLength(1);
  expect(raised[0]).toMatchObject({ ref: MACHINE_READING_REF, request: { notice: true } });
  expect(raised[0]).not.toMatchObject({ request: { ping: true } });
  await notices.sync(healthy);
  await notices.sync(healthy);
  expect(resolved).toEqual([MACHINE_READING_REF]);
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
