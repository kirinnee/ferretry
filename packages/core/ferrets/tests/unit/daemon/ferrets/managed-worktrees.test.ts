import { describe, expect, test } from 'bun:test';
import type { ManagedWorktreeSummary } from '../../../../contract/index.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { additivesFixture } from './additives-fixture.ts';
import { FakeFerrets } from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';

const ROW: ManagedWorktreeSummary = {
  path: '/fy-home-worktrees/repo-feature',
  branch: 'feature',
  repositoryRoot: '/work/repo',
  commonDirectory: '/work/repo/.git',
  relativeCwd: '',
  createdAt: '2026-11-07T09:00:00.000Z',
  initialHead: 'a'.repeat(40),
  branchPreexisted: false,
};

/** The service with only the seam `managedWorktrees` reads; nothing else may be reached. */
const service = (managedWorktrees?: () => Promise<readonly ManagedWorktreeSummary[]>) =>
  new FerretsService(new FerretRegistry([]), new FerretTokenDirectory(), {
    ready: async () => undefined,
    ...(managedWorktrees === undefined ? {} : { managedWorktrees }),
  } as unknown as FerretsPorts);

describe('the managed worktree registry read (additive contract member, lead ruling (B))', () => {
  test('answers the registry rows the worktrees module holds, unchanged', async () => {
    expect(await service(async () => [ROW]).managedWorktrees()).toEqual([ROW]);
  });

  test('with no registry bound, answers no managed worktree', async () => {
    expect(await service().managedWorktrees()).toEqual([]);
  });

  test('the fake answers what a test set, and nothing before', async () => {
    const fake = new FakeFerrets();
    expect(await fake.managedWorktrees()).toEqual([]);
    fake.setManagedWorktrees([ROW]);
    expect(await fake.managedWorktrees()).toEqual([ROW]);
  });
});

describe('a project folder that moved', () => {
  test('the service hands the move to the worktree registry, and with none bound does nothing', async () => {
    const moves: string[][] = [];
    const bound = new FerretsService(new FerretRegistry([]), new FerretTokenDirectory(), {
      ready: async () => undefined,
      relocateWorktrees: async (from: string, to: string) => void moves.push([from, to]),
    } as unknown as FerretsPorts);
    await bound.relocateWorktrees('/a', '/b');
    expect(moves).toEqual([['/a', '/b']]);
    await service().relocateWorktrees('/a', '/b');
  });

  test('the fake writes down what it was asked', async () => {
    const fake = new FakeFerrets();
    await fake.relocateWorktrees('/a', '/b');
    expect(fake.relocations).toEqual([{ from: '/a', to: '/b' }]);
  });

  test('only Projects may ask the port to relocate records', async () => {
    const f = additivesFixture();
    const moves: string[][] = [];
    const ports = (f.service as unknown as { ports: Record<string, unknown> }).ports;
    (f.service as unknown as { ports: Record<string, unknown> }).ports = {
      ...ports,
      relocateWorktrees: async (from: string, to: string) => void moves.push([from, to]),
    };
    await expect(ferretsPort(f.service, 'board').relocateWorktrees!('/a', '/b')).rejects.toMatchObject({ status: 403 });
    await ferretsPort(f.service, 'projects').relocateWorktrees!('/a', '/b');
    expect(moves).toEqual([['/a', '/b']]);
  });
});
