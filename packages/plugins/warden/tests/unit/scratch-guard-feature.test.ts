import { expect, test } from 'bun:test';
import { hours } from '@ferretry/std';
import type { TrashAuthorization } from '@ferretry/core-ferrets/contract';
import feature from '../../daemon/features/185-scratch-guard.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};
const candidate = { path: '/tmp/claude-1000/s/123456789012', owner: 'ended', endedAt: '2026-12-12T12:00:00.000Z' };

function context(over: { mayActAlone?: object; file?: () => unknown; blessed?: () => Promise<Set<string>> } = {}) {
  const state = {
    tick: undefined as (() => void) | undefined,
    interval: 0,
    stops: 0,
    warns: 0,
    moves: 0,
    reads: 0,
    records: [] as unknown[],
  };
  const answers: boolean[] = [];
  const ctx = {
    kernel: {
      clock: {
        every: (duration: number, callback: () => void) => {
          state.interval = duration;
          state.tick = callback;
          return () => {
            state.stops++;
          };
        },
      },
      config: { file: over.file ?? (() => ({ mayActAlone: { cleanUpWorktrees: true } })) },
      log: {
        info: (_event: string, data: unknown) => {
          state.records.push(data);
        },
        warn: () => {
          state.warns++;
        },
      },
    },
    ferrets: {
      recordScratch: async () => {
        state.reads++;
      },
      purgeScratch: async () => {},
      scratchTrashCandidates: async () => [candidate],
      trashScratch: async (_request: unknown, authorization: TrashAuthorization) => {
        state.moves++;
        answers.push(await authorization.confirm(), authorization.authorized());
        return { expiresAt: 'tomorrow' };
      },
    },
    currentConfig: async () => ({ enabled: true, mayActAlone: over.mayActAlone ?? { cleanUpWorktrees: true } }),
    late: { service: { blessedOwners: over.blessed ?? (async () => new Set<string>()), blessingRevision: () => 0 } },
  } as unknown as WardenContext;
  return { ctx, state, answers };
}

test('the feature wires one hourly scratch look, and a cancellable timer', async () => {
  const { ctx, state, answers } = context();
  const armed = feature.register(ctx).arm!(() => false);
  expect(state.interval).toBe(hours(1));
  state.tick!();
  await flush();
  expect(state.moves).toBe(1);
  expect(answers).toEqual([true, true]);
  expect(state.records).toEqual([{ folder: candidate.path, trashed: true, reason: 'held until tomorrow' }]);
  armed.stopTick!();
  expect(state.stops).toBe(1);
  await armed.drain!();
});

test('it is behind the worktree cleanup switch: off, or only the leftover-browser switch on, does nothing', async () => {
  for (const mayActAlone of [{ closeLeftovers: true, cleanUpWorktrees: false }, { closeLeftovers: true }]) {
    const { ctx, state } = context({ mayActAlone });
    const armed = feature.register(ctx).arm!(() => false);
    state.tick!();
    await flush();
    expect(state.moves + state.reads).toBe(0);
    await armed.drain!();
  }
});

test('an unreadable blessing list is not an empty one: nothing moves and the tick says so', async () => {
  const { ctx, state } = context({
    blessed: async () => {
      throw new Error('the blessings section is damaged');
    },
  });
  const armed = feature.register(ctx).arm!(() => false);
  state.tick!();
  await flush();
  expect(state.moves).toBe(0);
  expect(state.warns).toBe(1);
  await armed.drain!();
});

test('the last look reads the settings in effect: a switch turned off is seen at once, and the file is parsed once per version', async () => {
  let file: unknown = { mayActAlone: { cleanUpWorktrees: true } };
  const seen: boolean[] = [];
  const { ctx, state } = context({ file: () => file });
  (ctx.ferrets as { trashScratch: unknown }).trashScratch = async (
    _request: unknown,
    authorization: TrashAuthorization,
  ) => {
    await authorization.confirm();
    seen.push(authorization.authorized(), authorization.authorized());
    file = { mayActAlone: { cleanUpWorktrees: false } };
    seen.push(authorization.authorized());
    return { expiresAt: 'tomorrow' };
  };
  const armed = feature.register(ctx).arm!(() => false);
  state.tick!();
  await flush();
  expect(seen).toEqual([true, true, false]);
  await armed.drain!();
});
