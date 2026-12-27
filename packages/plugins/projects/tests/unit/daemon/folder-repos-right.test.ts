import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { FolderReposAnswer } from '../../../contract/index.ts';
import { folderReposRoute } from '../../../daemon/features/folder-repos/routes.ts';
import { fakeMachine, listingBrowser, registryOver } from './support.ts';

/**
 * The folder answer names logins and what each may do, so Git accounts is asked only for a caller that may SEE the accounts
 * (`secrets.use`, the right of Git accounts' own list): `filesystem.use` alone gets the folder part and nothing about accounts.
 */
const callOf = (holds: readonly string[]): CallContext =>
  ({
    request: { text: async () => JSON.stringify({ path: '/home/me/work' }) },
    params: new Map(),
    governance: {
      decide: (demand: { capability: string; axis: string }) => ({
        allowed: holds.includes(`${demand.capability}.${demand.axis}`),
        refusal: 'no-grant',
      }),
    },
  }) as unknown as CallContext;

const run = async (holds: readonly string[]) => {
  const asked: { owner: string; name: string }[][] = [];
  const { registry } = registryOver(fakeMachine(['/home/me/work']));
  const route = folderReposRoute(
    registry,
    { browser: listingBrowser('/home/me/work', () => ['app']) },
    async () => '/home/me',
    () => async pairs => {
      asked.push([...pairs]);
      return { accounts: [{ id: 'a1', login: 'anna', reach: pairs.map(() => 'push' as const) }], notAsked: 0 };
    },
  );
  const response = await route(callOf(holds));
  return { asked, answer: JSON.parse(String(response.body)) as FolderReposAnswer };
};

describe('folder-repos: the right to see the accounts', () => {
  test('with secrets.use the accounts are asked and answered', async () => {
    const { asked, answer } = await run(['filesystem.use', 'secrets.use']);
    expect(asked).toHaveLength(1);
    expect(answer.repos[0]?.accounts?.[0]?.login).toBe('anna');
    expect(answer.accountsHidden).toBeUndefined();
  });

  test('without it reach is never called: accounts are absent (not asked), nothing says "none", and the page may say why', async () => {
    const { asked, answer } = await run(['filesystem.use']);
    expect(asked).toEqual([]);
    expect(answer.repos.map(repo => repo.path)).toEqual(['app']);
    expect(answer.repos.every(repo => repo.accounts === undefined)).toBe(true);
    expect(answer.accountsNotAsked).toBe(0);
    expect(answer.accountsHidden).toBe('no-right');
  });

  test('a caller who only lacks a fresh passkey is told so, not that it has no right', async () => {
    const call = callOf(['filesystem.use']) as unknown as { governance: { decide: () => unknown } };
    call.governance.decide = () => ({ allowed: false, refusal: 'step-up-required' });
    const { registry } = registryOver(fakeMachine(['/home/me/work']));
    const route = folderReposRoute(
      registry,
      { browser: listingBrowser('/home/me/work', () => ['app']) },
      async () => '/home/me',
      () => async () => undefined,
    );
    const response = await route(call as unknown as CallContext);
    expect((JSON.parse(String(response.body)) as FolderReposAnswer).accountsHidden).toBe('step-up');
  });

  test('a call with no standing at all is treated as without the right', async () => {
    const { asked } = await run([]);
    expect(asked).toEqual([]);
  });
});
