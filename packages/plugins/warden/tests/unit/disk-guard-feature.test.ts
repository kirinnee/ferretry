import { expect, test } from 'bun:test';
import { hours } from '@ferretry/std';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import feature from '../../daemon/features/180-disk-guard.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
test('the feature wires one hourly cleanup, current owner holds and a cancellable timer', async () => {
  let tick: (() => void) | undefined;
  let interval = 0;
  let stops = 0;
  let trashes = 0;
  let warns = 0;
  let held = false;
  const records: unknown[] = [];
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const context = {
    kernel: {
      clock: {
        every: (duration: number, callback: () => void) => {
          interval = duration;
          tick = callback;
          return () => {
            stops++;
          };
        },
      },
      log: {
        info: (_event: string, data: unknown) => {
          records.push(data);
        },
        warn: () => {
          warns++;
        },
      },
    },
    ferrets: {
      list: async () => [
        ferretSummary({
          id: 'ended',
          folder: '/work/tree',
          state: 'stopped',
          mode: 'auto',
          birth: 'agent',
          stateAt: '2026-12-17T12:00:00.000Z',
        }),
      ],
      rosterComplete: async () => true,
      purgeTrashed: async () => {},
    },
    host: {
      tidy: () => ({
        trashMergedWorktree: async () => {
          trashes++;
          return { trashed: true, reason: 'merged' };
        },
      }),
    },
    nowMs: () => now,
    currentConfig: async () => ({ enabled: true, mayActAlone: { closeLeftovers: true } }),
    late: { service: { status: async () => ({ blessings: [] }) } },
    boundedHold: async (value: Promise<string | undefined>) => await value,
    ladderHeld: async () => {
      if (held) throw new Error('unreadable');
      return undefined;
    },
  } as unknown as WardenContext;
  const contribution = feature.register(context);
  expect(trashes).toBe(0);
  const armed = contribution.arm!(() => false);
  expect(interval).toBe(hours(1));
  tick!();
  await flush();
  expect(trashes).toBe(1);
  expect(records).toEqual([{ folder: '/work/tree', trashed: true, reason: 'merged' }]);
  held = true;
  tick!();
  await flush();
  expect(warns).toBe(1);
  expect(trashes).toBe(1);
  armed.stopTick!();
  expect(stops).toBe(1);
});
test('an older host with no Tidy does nothing on the hourly tick', async () => {
  let tick: (() => void) | undefined;
  let reads = 0;
  const context = {
    kernel: {
      clock: {
        every: (_duration: number, callback: () => void) => {
          tick = callback;
          return () => {};
        },
      },
      log: { warn: () => {} },
    },
    ferrets: {
      list: async () => {
        reads++;
        return [];
      },
    },
    host: {},
    currentConfig: async () => ({ enabled: true, mayActAlone: { closeLeftovers: true } }),
  } as unknown as WardenContext;
  feature.register(context).arm!(() => false);
  tick!();
  await flush();
  expect(reads).toBe(0);
});
