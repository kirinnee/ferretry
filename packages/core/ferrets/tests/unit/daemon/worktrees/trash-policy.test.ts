import { expect, test } from 'bun:test';
import { valuableIgnoredName, WORKTREE_TRASH_KEEP_MS } from '../../../../daemon/lib/worktrees/trash-policy.ts';
import { worktreeProcessInUse } from '../../../../daemon/adapters/worktrees/process-use.ts';
import type { HostFactsPort } from '@ferretry/kernel/contract';

test.each([
  'node_modules/',
  '.direnv/',
  'coverage/',
  'dist/',
  'pkg/node_modules/cache',
  'pkg/dist/',
  '.fy-trash/',
  '.fy-trash/note',
])('rebuildable ignored directory %s', name => {
  expect(valuableIgnoredName(`! ${name}\0`)).toBeUndefined();
});
test.each([
  '.env',
  'notes/',
  'redis.db',
  'my-node_modules/',
  'node_modules-notes/',
  'dist',
  'a/../dist/',
  '/dist/',
  'nested/.fy-trash/',
])('keeps valuable ignored %s', name => {
  expect(valuableIgnoredName(`! ${name}\0`)).toBe(name);
});
test('empty status, rename source, complete listing and retention', () => {
  expect(valuableIgnoredName('')).toBeUndefined();
  expect(valuableIgnoredName('2 N... rename\0! original ignored-looking name\0! dist/\0')).toBeUndefined();
  expect(() => valuableIgnoredName('! node_modules/')).toThrow('incomplete');
  expect(WORKTREE_TRASH_KEEP_MS).toBe(604_800_000);
});
const facts = (cwd: (pid: number) => Promise<string | undefined>, pids = async () => [1, 2]) =>
  ({ pids, procWorkingDirectory: cwd }) as unknown as HostFactsPort;
test('process cwd containment includes nested paths, never a string prefix', async () => {
  expect(
    await worktreeProcessInUse(
      facts(async () => '/work/repo/nested'),
      '/work/repo',
    ),
  ).toBe(true);
  expect(
    await worktreeProcessInUse(
      facts(async () => '/work/repository'),
      '/work/repo',
    ),
  ).toBe(false);
  expect(
    await worktreeProcessInUse(
      facts(async () => undefined),
      '/work/repo',
    ),
  ).toBe(false);
  expect(
    await worktreeProcessInUse(
      facts(async () => {
        throw new Error('unreadable');
      }),
      '/work/repo',
    ),
  ).toBeUndefined();
  expect(
    await worktreeProcessInUse(
      facts(
        async () => '/',
        async () => {
          throw new Error('no procfs');
        },
      ),
      '/work/repo',
    ),
  ).toBeUndefined();
});
test('Darwin relies on the existing ferret and terminal occupancy proofs', async () => {
  expect(await worktreeProcessInUse({ ...facts(async () => undefined), platform: 'darwin' }, '/work/repo')).toBe(false);
});
