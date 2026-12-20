import { expect, test } from 'bun:test';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { endedWorkFolders, WardenDiskGuard } from '../../daemon/lib/disk-guard.ts';
const now = Date.parse('2026-12-20T12:00:00.000Z');
const old = new Date(now - 8 * 24 * 60 * 60_000).toISOString();
const done = (over: Record<string, unknown> = {}) =>
  ferretSummary({
    id: 'ended',
    folder: '/work/feature',
    birth: 'agent',
    mode: 'auto',
    state: 'stopped',
    stateAt: old,
    ...over,
  });
test('only a single ended, unheld automatic ferret older than seven days is offered to Tidy', () => {
  const d = done();
  expect(endedWorkFolders([d], new Set(), now)).toEqual([d]);
  expect(endedWorkFolders([d], new Set([d.id]), now)).toEqual([]);
  expect(endedWorkFolders([d, done({ id: 'second' })], new Set(), now)).toEqual([]);
  expect(endedWorkFolders([d, done({ id: 'nested', folder: '/work/feature/sub' })], new Set(), now)).toHaveLength(1);
  expect(endedWorkFolders([d, done({ id: 'neighbor', folder: '/work/features' })], new Set(), now)).toHaveLength(2);
  for (const age of [24 * 60 * 60_000, 7 * 24 * 60 * 60_000])
    expect(endedWorkFolders([done({ stateAt: new Date(now - age).toISOString() })], new Set(), now)).toEqual([]);
  expect(
    endedWorkFolders([done({ stateAt: new Date(now - 7 * 24 * 60 * 60_000 - 1).toISOString() })], new Set(), now),
  ).toHaveLength(1);
});
test.each([
  { state: 'idle' },
  { state: 'working' },
  { mode: 'interactive' },
  { mode: undefined },
  { birth: 'person' },
  { birth: undefined },
  { machine: 'other-machine' },
  { stateAt: new Date(now).toISOString() },
  { stateAt: new Date(now + 1).toISOString() },
  { folder: 'relative' },
  { folder: '/work/a/../feature' },
  { folder: '/' },
])('keeps unsafe eligibility %j', over => {
  expect(endedWorkFolders([done(over)], new Set(), now)).toEqual([]);
});
test('unreadable time is no eligibility', () => {
  expect(endedWorkFolders([done()], new Set(), NaN)).toEqual([]);
  expect(endedWorkFolders([{ ...done(), stateAt: 'invalid' } as FerretSummary], new Set(), now)).toEqual([]);
});
function world() {
  let enabled = true;
  let ready: boolean | undefined = true;
  let tidy = true;
  let held = false;
  let throws = false;
  let stop = false;
  let fleet: readonly FerretSummary[] = [done()];
  let kept = new Set<string>();
  let reads = 0;
  let act = 0;
  let purges = 0;
  let list: () => Promise<readonly FerretSummary[]> = async () => {
    reads++;
    return fleet;
  };
  const deps: ConstructorParameters<typeof WardenDiskGuard>[0] = {
    record: () => {},
    enabled: async () => enabled,
    nowMs: () => now,
    ferrets: {
      list: async () => await list(),
      get rosterComplete() {
        return ready === undefined ? undefined : async () => ready === true;
      },
      purgeTrashed: async () => {
        purges++;
      },
    },
    tidy: () =>
      tidy
        ? {
            trashMergedWorktree: async () => {
              act++;
              if (throws) throw new Error('unreadable');
              return { trashed: true, reason: 'merged' };
            },
          }
        : undefined,
    kept: async () => kept,
    held: async () => held,
  };
  const guard = new WardenDiskGuard(deps);
  return {
    guard,
    deps,
    stopped: () => stop,
    get act() {
      return act;
    },
    get purges() {
      return purges;
    },
    get reads() {
      return reads;
    },
    enabled: (v: boolean) => {
      enabled = v;
    },
    ready: (v: boolean | undefined) => {
      ready = v;
    },
    tidy: (v: boolean) => {
      tidy = v;
    },
    held: (v: boolean) => {
      held = v;
    },
    stop: () => {
      stop = true;
    },
    fleet: (v: typeof fleet) => {
      fleet = v;
    },
    kept: (v: Set<string>) => {
      kept = v;
    },
    fail: () => {
      throws = true;
    },
    list: (v: typeof list) => {
      list = v;
    },
  };
}
test('asks Tidy once, retains one trash owner, and honors fresh owner holds', async () => {
  const w = world();
  await w.guard.look();
  expect(w.act).toBe(1);
  expect(w.purges).toBe(1);
  expect(w.reads).toBe(2);
  w.held(true);
  await w.guard.look();
  expect(w.act).toBe(1);
  w.held(false);
  w.kept(new Set(['ended']));
  await w.guard.look();
  expect(w.act).toBe(1);
});
test.each(['disabled', 'tidy-off', 'unknown-roster', 'incomplete-roster', 'stopped'] as const)(
  'does nothing when %s',
  async kind => {
    const w = world();
    if (kind === 'disabled') w.enabled(false);
    if (kind === 'tidy-off') w.tidy(false);
    if (kind === 'unknown-roster') w.ready(undefined);
    if (kind === 'incomplete-roster') w.ready(false);
    if (kind === 'stopped') w.stop();
    await w.guard.look(w.stopped);
    expect(w.act).toBe(0);
    expect(w.purges).toBe(0);
  },
);
test('old Tidy and Ferrets doubles lacking additive methods give no automatic permission', async () => {
  const w = world();
  await new WardenDiskGuard({ ...w.deps, tidy: () => ({}) }).look();
  expect(w.purges).toBe(0);
  await new WardenDiskGuard({ ...w.deps, ferrets: { list: w.deps.ferrets.list } }).look();
  expect(w.act).toBe(0);
  await new WardenDiskGuard({
    ...w.deps,
    ferrets: { list: w.deps.ferrets.list, rosterComplete: async () => true },
  }).look();
  expect(w.act).toBe(1);
});
test('a resumed, shared or moved folder after the first look is never offered', async () => {
  for (const next of [
    [done({ state: 'idle' })],
    [done(), done({ id: 'second' })],
    [done({ folder: '/work/elsewhere' })],
    [done({ stateAt: new Date(now).toISOString() })],
  ]) {
    const w = world();
    let reads = 0;
    w.list(async () => (++reads === 1 ? [done()] : next));
    await w.guard.look();
    expect(w.act).toBe(0);
  }
});
test('roster failure and shutdown after a read cannot authorize a trash', async () => {
  const w = world();
  w.list(async () => {
    w.stop();
    return [done()];
  });
  await w.guard.look(w.stopped);
  expect(w.act).toBe(0);
  expect(w.purges).toBe(0);
  const other = world();
  await new WardenDiskGuard({
    ...other.deps,
    held: async () => {
      other.ready(false);
      return false;
    },
  }).look();
  expect(other.act).toBe(0);
  const last = world();
  let keptReads = 0;
  await new WardenDiskGuard({
    ...last.deps,
    kept: async () => {
      if (++keptReads === 2) last.stop();
      return new Set();
    },
  }).look(last.stopped);
  expect(last.act).toBe(0);
});
test('one in-flight look, and a read error releases it for the next sweep', async () => {
  const w = world();
  let release: ((value: readonly FerretSummary[]) => void) | undefined;
  w.list(
    async () =>
      await new Promise(resolve => {
        release = resolve;
      }),
  );
  const looking = w.guard.look();
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await w.guard.look();
  expect(w.act).toBe(0);
  w.list(async () => [done()]);
  release!([done()]);
  await looking;
  expect(w.act).toBe(1);
  w.fail();
  await expect(w.guard.look()).rejects.toThrow('unreadable');
  await expect(w.guard.look()).rejects.toThrow('unreadable');
  expect(w.act).toBe(3);
});
test('caps one hourly pass at 25 folders', async () => {
  const w = world();
  w.fleet(Array.from({ length: 26 }, (_, i) => done({ id: `done-${i}`, folder: `/work/tree-${i}` })));
  await w.guard.look();
  expect(w.act).toBe(25);
});
test('an owner who takes the screen during the last roster read keeps the folder', async () => {
  const w = world();
  let heldReads = 0;
  await new WardenDiskGuard({ ...w.deps, held: async () => ++heldReads === 2 }).look();
  expect(w.act).toBe(0);
});
test('Tidy refusal is recorded by name without a second cleanup rule', async () => {
  const w = world();
  const recorded: unknown[] = [];
  await new WardenDiskGuard({
    ...w.deps,
    tidy: () => ({ trashMergedWorktree: async () => ({ trashed: false, reason: 'kept: ignored entry .env' }) }),
    record: (folder, result) => {
      recorded.push({ folder, ...result });
    },
  }).look();
  expect(recorded).toEqual([{ folder: '/work/feature', trashed: false, reason: 'kept: ignored entry .env' }]);
});
