import { expect, test } from 'bun:test';
import { hours } from '@ferretry/std';
import type { TrashAuthorization } from '@ferretry/core-ferrets/contract';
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
  let screenReads = 0;
  let kept = false;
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
      worktreeTrashCandidates: async () => [
        { path: '/work/tree', owner: 'ended', endedAt: '2026-12-12T12:00:00.000Z' },
      ],
      purgeTrashed: async () => {},
    },
    host: {
      tidy: () => ({
        trashReady: () => true,
        trashMergedWorktree: async () => {
          trashes++;
          return { trashed: true, reason: 'merged' };
        },
      }),
    },
    nowMs: () => now,
    currentConfig: async () => ({ enabled: true, mayActAlone: { cleanUpWorktrees: true } }),
    late: { service: { blessedOwners: async () => new Set(kept ? ['ended'] : []), blessingRevision: () => 0 } },
    boundedHold: async (value: Promise<string | undefined>) => await value,
    ladderHeld: async () => {
      screenReads++;
      throw new Error('screen holds must not be read for ended work folders');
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
  kept = true;
  tick!();
  await flush();
  expect(warns).toBe(0);
  expect(trashes).toBe(1);
  expect(screenReads).toBe(0);
  armed.stopTick!();
  expect(stops).toBe(1);
  await armed.drain!();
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
      worktreeTrashCandidates: async () => {
        reads++;
        return [];
      },
    },
    host: {},
    currentConfig: async () => ({ enabled: true, mayActAlone: { cleanUpWorktrees: true } }),
  } as unknown as WardenContext;
  feature.register(context).arm!(() => false);
  tick!();
  await flush();
  expect(reads).toBe(0);
});
test('an unreadable blessing list is not an empty one: nothing moves and the tick says so', async () => {
  let tick: (() => void) | undefined;
  let trashes = 0;
  let warns = 0;
  const context = {
    kernel: {
      clock: {
        every: (_duration: number, callback: () => void) => {
          tick = callback;
          return () => {};
        },
      },
      log: {
        info: () => {},
        warn: () => {
          warns++;
        },
      },
    },
    ferrets: {
      worktreeTrashCandidates: async () => [
        { path: '/work/tree', owner: 'ended', endedAt: '2026-12-12T12:00:00.000Z' },
      ],
      purgeTrashed: async () => {
        trashes++;
      },
    },
    host: {
      tidy: () => ({
        trashReady: () => true,
        trashMergedWorktree: async () => {
          trashes++;
          return { trashed: true, reason: 'merged' };
        },
      }),
    },
    currentConfig: async () => ({ enabled: true, mayActAlone: { cleanUpWorktrees: true } }),
    late: {
      service: {
        blessedOwners: async () => {
          throw new Error('the blessings section is damaged');
        },
      },
    },
  } as unknown as WardenContext;
  const armed = feature.register(context).arm!(() => false);
  tick!();
  await flush();
  expect(trashes).toBe(0);
  expect(warns).toBe(1);
  await armed.drain!();
});
test.each([
  ['its own switch is off (closing leftover browsers is on)', { closeLeftovers: true, cleanUpWorktrees: false }],
  ['only the leftover-browser switch is set', { closeLeftovers: true }],
])('the hourly cleanup does nothing when %s', async (_why, mayActAlone) => {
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
      log: { info: () => {}, warn: () => {} },
    },
    ferrets: {
      worktreeTrashCandidates: async () => {
        reads++;
        return [];
      },
      purgeTrashed: async () => {
        reads++;
      },
    },
    host: {
      tidy: () => ({ trashReady: () => true, trashMergedWorktree: async () => ({ trashed: true, reason: 'x' }) }),
    },
    currentConfig: async () => ({ enabled: true, mayActAlone }),
    late: { service: { blessedOwners: async () => new Set<string>() } },
  } as unknown as WardenContext;
  const armed = feature.register(context).arm!(() => false);
  tick!();
  await flush();
  expect(reads).toBe(0);
  await armed.drain!();
});

test('the last look reads the settings in effect, and sees a switch turned off at once', async () => {
  let tick: (() => void) | undefined;
  let file: unknown = { mayActAlone: { cleanUpWorktrees: true } };
  let revision = 0;
  const answers: boolean[] = [];
  const context = {
    kernel: {
      clock: {
        every: (_duration: number, callback: () => void) => {
          tick = callback;
          return () => {};
        },
      },
      config: { file: () => file },
      log: { info: () => {}, warn: () => {} },
    },
    ferrets: {
      worktreeTrashCandidates: async () => [
        { path: '/work/tree', owner: 'ended', endedAt: '2026-12-12T12:00:00.000Z' },
      ],
      purgeTrashed: async () => {},
    },
    host: {
      tidy: () => ({
        trashReady: () => true,
        trashMergedWorktree: async (_path: string, authorization: TrashAuthorization) => {
          answers.push(await authorization.confirm(), authorization.authorized());
          revision++;
          answers.push(authorization.authorized(), await authorization.confirm());
          file = { mayActAlone: { cleanUpWorktrees: false } };
          answers.push(authorization.authorized());
          return { trashed: false, reason: 'refused by Core' };
        },
      }),
    },
    currentConfig: async () => ({ enabled: true, mayActAlone: { cleanUpWorktrees: true } }),
    late: { service: { blessedOwners: async () => new Set<string>(), blessingRevision: () => revision } },
  } as unknown as WardenContext;
  const armed = feature.register(context).arm!(() => false);
  tick!();
  await flush();
  expect(answers).toEqual([true, true, false, true, false]);
  await armed.drain!();
});
