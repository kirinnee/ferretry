import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { COMPACTION_HISTORY_STATE, REMINDER_ZONE_STATE } from '../../../contract/index.ts';
import { compactionHistory, reminderZone } from '../../../daemon/lib/feed/remembered.ts';

const record = (durationMs: number, model?: string) => ({
  harness: 'claude' as const,
  durationMs,
  at: '2026-11-14T10:00:00.000Z',
  ...(model ? { model } : {}),
});

/** A narrower file that is damaged, as the kernel answers it: reads as present-but-empty and refuses every write. */
const damaged = (
  writes: string[],
  failure: Error = Object.assign(new Error('damaged'), { name: 'StoreDamagedError' }),
): StatePort =>
  ({
    read: async () => ({ ok: true }),
    version: async () => ({}),
    write: async () => {
      writes.push('write');
      throw failure;
    },
  }) as never;

describe('the compaction history', () => {
  test('answers the harness asked about: a model’s own durations once it has three, else its harness’s, the newest twenty', async () => {
    const history = compactionHistory(new MemoryStateFolder().port([COMPACTION_HISTORY_STATE]));
    expect(await history.durations('claude', undefined)).toEqual([]);
    await Promise.all([record(1, 'm'), record(2, 'm'), record(3, 'other')].map(entry => history.record(entry)));
    expect(await history.durations('claude', 'm')).toEqual([1, 2, 3]);
    await history.record(record(4, 'm'));
    expect(await history.durations('claude', 'm')).toEqual([1, 2, 4]);
    for (let n = 0; n < 60; n++) await history.record(record(100 + n));
    expect(await history.durations('claude', undefined)).toEqual(Array.from({ length: 20 }, (_, n) => 140 + n));
  });

  test('a damaged file reads as no history and a sample recorded meanwhile is dropped; any other write failure is the caller’s', async () => {
    const writes: string[] = [];
    const history = compactionHistory(damaged(writes));
    expect(await history.durations('claude', undefined)).toEqual([]);
    await history.record(record(5));
    expect(writes).toEqual(['write']);
    await expect(compactionHistory(damaged([], new Error('disk full'))).record(record(5))).rejects.toThrow('disk full');
  });
});

describe('the reminder zone', () => {
  const open = (folder: MemoryStateFolder) => reminderZone(folder.port([REMINDER_ZONE_STATE]), () => 'Host/Zone');

  test('answers the host zone on a fresh install until a device reports; a report is kept across a restart', async () => {
    const folder = new MemoryStateFolder();
    const zone = open(folder);
    expect(await zone.current()).toBe('Host/Zone');
    await zone.report('Asia/Tokyo');
    expect(await zone.current()).toBe('Asia/Tokyo');
    expect(await open(folder).current()).toBe('Asia/Tokyo');
  });

  test('a damaged file, or one that cannot be looked at, fails closed to no zone; a report in this run answers from memory', async () => {
    const zone = reminderZone(damaged([]), () => 'Host/Zone');
    expect(await zone.current()).toBeUndefined();
    await zone.report('Europe/Paris');
    expect(await zone.current()).toBe('Europe/Paris');
    const unreadable = { read: async () => Promise.reject(new Error('io')) } as never;
    expect(await reminderZone(unreadable, () => 'Host/Zone').current()).toBeUndefined();
  });
});
