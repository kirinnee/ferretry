import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { REMINDER_ZONE_STATE } from '../../../contract/index.ts';
import { StateReminderZone } from '../../../daemon/adapters/usage/state-reminder-zone.ts';

function memory(options: { stored?: string; damaged?: boolean; writeFails?: 'damaged' | 'other' } = {}) {
  const writes: unknown[] = [];
  let reads = 0;
  const port = {
    read: async () => {
      reads += 1;
      if (options.damaged === true) return { ok: false, error: { code: 'invalid' } };
      return { ok: true, value: options.stored === undefined ? undefined : { timeZone: options.stored } };
    },
    write: async (file: unknown, value: unknown) => {
      expect(file).toBe(REMINDER_ZONE_STATE);
      if (options.writeFails === 'damaged') throw Object.assign(new Error('damaged'), { name: 'StoreDamagedError' });
      if (options.writeFails === 'other') throw new Error('disk full');
      writes.push(value);
    },
  } as unknown as StatePort;
  return { port, writes, reads: () => reads };
}

test('the host zone answers until a device reports; one report is kept in state and read once', async () => {
  const m = memory();
  const zone = new StateReminderZone(m.port, () => 'Europe/Berlin');
  expect(await zone.current()).toBe('Europe/Berlin');
  await zone.report('Asia/Tokyo');
  expect(await zone.current()).toBe('Asia/Tokyo');
  await zone.report('Asia/Tokyo');
  expect(m.writes).toEqual([{ timeZone: 'Asia/Tokyo' }]);
  expect(m.reads()).toBe(1);
});

test('a stored zone survives a restart, and the same report writes nothing', async () => {
  const m = memory({ stored: 'America/Denver' });
  const zone = new StateReminderZone(m.port, () => 'UTC');
  expect(await zone.current()).toBe('America/Denver');
  await zone.report('America/Denver');
  expect(m.writes).toEqual([]);
});

test('a damaged file reads as nothing reported and a refused write keeps the report in memory only', async () => {
  const m = memory({ damaged: true, writeFails: 'damaged' });
  const zone = new StateReminderZone(m.port, () => 'UTC');
  expect(await zone.current()).toBe('UTC');
  await zone.report('Asia/Tokyo');
  expect(await zone.current()).toBe('Asia/Tokyo');
});

test('any other write failure is the caller’s to see', async () => {
  const zone = new StateReminderZone(memory({ writeFails: 'other' }).port, () => 'UTC');
  await expect(zone.report('Asia/Tokyo')).rejects.toThrow('disk full');
});
