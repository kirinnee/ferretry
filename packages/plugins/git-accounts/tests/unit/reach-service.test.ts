import { describe, expect, it } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { GitAccount, GitApiAnswer, GitApiCall, GitRepositoryList } from '../../contract/index.ts';
import { ReachService } from '../../daemon/features/reach/service.ts';

const account = (id: string, login: string): GitAccount => ({ id, login }) as unknown as GitAccount;
const answer = (status: number, body?: unknown, headers: GitApiAnswer['headers'] = {}): GitApiAnswer => ({
  status,
  body,
  headers,
});

const make = (
  accounts: readonly GitAccount[],
  reply: (id: string, call: GitApiCall) => GitApiAnswer | Error,
  held: Record<string, GitRepositoryList> = {},
) => {
  const calls: { id: string; path: string }[] = [];
  const service = new ReachService({
    accounts: {
      list: async () => accounts,
      api: async (id, call) => {
        calls.push({ id, path: call.path });
        const got = reply(id, call);
        if (got instanceof Error) throw got;
        return got;
      },
    },
    peek: id => held[id],
  });
  return { service, calls };
};

const A = { owner: 'anna', name: 'shop' };
const B = { owner: 'anna', name: 'api' };

describe('reach: four words, never a token', () => {
  it('GitHub’s own permissions.push says push or read; 404 says none', async () => {
    const { service } = make([account('a1', 'anna')], (_id, call) =>
      call.path.endsWith('/shop')
        ? answer(200, { permissions: { push: true } })
        : call.path.endsWith('/api')
          ? answer(200, { permissions: { push: false } })
          : answer(404),
    );
    const out = await service.reach([A, B, { owner: 'anna', name: 'gone' }]);
    expect(out.accounts[0]?.reach).toEqual(['push', 'read', 'none']);
    expect(out.notAsked).toBe(0);
  });

  it('what is held says it first (canPush), and GitHub is not asked for that repository', async () => {
    const list = {
      repositories: [
        { owner: 'Anna', name: 'Shop', canPush: true },
        { owner: 'anna', name: 'api' },
      ],
    } as unknown as GitRepositoryList;
    const { service, calls } = make([account('a1', 'anna')], () => answer(200, { permissions: { push: false } }), {
      a1: list,
    });
    const out = await service.reach([A, B]);
    expect(out.accounts[0]?.reach).toEqual(['push', 'read']);
    // only `api` (held but canPush absent) was asked
    expect(calls.map(call => call.path)).toEqual(['/repos/anna/api']);
  });

  it('a 200 with no permissions is unknown with no cause, never push', async () => {
    const { service } = make([account('a1', 'anna')], () => answer(200, {}));
    const out = await service.reach([A]);
    expect(out.accounts[0]?.reach).toEqual(['unknown']);
    expect(out.accounts[0]?.cause).toBeUndefined();
  });

  it('accounts.api throwing a 401 is signed-out (and stops that account), not unreachable', async () => {
    const { service, calls } = make([account('a1', 'anna')], () => new ApiError(401, 'no', 'x'));
    const out = await service.reach([A, B]);
    expect(out.accounts[0]).toMatchObject({ reach: ['unknown', 'unknown'], cause: 'signed-out' });
    expect(calls).toHaveLength(1);
  });

  it('a renamed repository (301) is unknown with no cause and the rest goes on', async () => {
    const { service, calls } = make([account('a1', 'anna')], (_id, call) =>
      call.path.endsWith('/shop') ? answer(301) : answer(200, { permissions: { push: true } }),
    );
    const out = await service.reach([A, B]);
    expect(out.accounts[0]?.reach).toEqual(['unknown', 'push']);
    expect(out.accounts[0]?.cause).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  it('"." and ".." and a leading "-" are never put into a path', async () => {
    const { service, calls } = make([account('a1', 'anna')], () => answer(404));
    const out = await service.reach([
      { owner: 'anna', name: '..' },
      { owner: '-x', name: 'a' },
      { owner: '.', name: 'a' },
    ]);
    expect(out.accounts[0]?.reach).toEqual(['unknown', 'unknown', 'unknown']);
    expect(calls).toEqual([]);
  });

  it('an api that never answers: the first account stops at its first timeout, a second unreachable account stops all, one limit for the question', async () => {
    const asked: string[] = [];
    const service = new ReachService({
      accounts: {
        list: async () => [account('a1', 'anna'), account('a2', 'u2'), account('a3', 'u3')],
        api: async (id, call) => {
          asked.push(`${id} ${call.path}`);
          return await new Promise<GitApiAnswer>(() => {});
        },
      },
      peek: () => undefined,
      timeoutMs: 30,
    });
    const started = Date.now();
    const out = await service.reach([A, B, { owner: 'anna', name: 'c' }]);
    expect(Date.now() - started).toBeLessThan(2000);
    // the one limit (30 ms) was used up by the first account: nobody else is asked, and every word is unknown with its cause
    expect(asked).toEqual(['a1 /repos/anna/shop']);
    expect(out.accounts.map(row => row.cause)).toEqual(['unreachable', 'unreachable', 'unreachable']);
    expect(out.accounts.every(row => row.reach.every(word => word === 'unknown'))).toBe(true);
  });

  it('signed out (401) is unknown with its cause beside the account, and the rest of that account is not asked', async () => {
    const { service, calls } = make([account('a1', 'anna')], () => answer(401));
    const out = await service.reach([A, B]);
    expect(out.accounts[0]).toMatchObject({ reach: ['unknown', 'unknown'], cause: 'signed-out' });
    expect(calls).toHaveLength(1);
  });

  it('a used-up limit is unknown with the time it is back, never none', async () => {
    const { service } = make([account('a1', 'anna')], () =>
      answer(403, undefined, { rateLimitRemaining: '0', rateLimitReset: '1798368000' }),
    );
    const out = await service.reach([A]);
    expect(out.accounts[0]).toMatchObject({ reach: ['unknown'], cause: 'limit' });
    expect(out.limitUntil).toBe('2026-12-27T10:40:00.000Z');
  });

  it('no answer (the call throws) is unknown (unreachable), never none', async () => {
    const { service } = make([account('a1', 'anna')], () => new Error('socket closed'));
    const out = await service.reach([A]);
    expect(out.accounts[0]).toMatchObject({ reach: ['unknown'], cause: 'unreachable' });
  });

  it('exactly as many words as were asked, at the same places: a double gets the same word twice, an odd name is unknown at its place', async () => {
    const { service, calls } = make([account('a1', 'anna')], () => answer(200, { permissions: { push: true } }));
    const out = await service.reach([A, { owner: 'anna', name: 'sh op' }, { owner: 'ANNA', name: 'SHOP' }]);
    expect(out.accounts[0]?.reach).toEqual(['push', 'unknown', 'push']);
    expect(calls).toHaveLength(1);
  });

  it('the owner’s account is asked first; at most 5 accounts are asked and the rest are counted', async () => {
    const many = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6']
      .map(login => account(login, login))
      .concat([account('a1', 'anna')]);
    const { service } = make(many, () => answer(404));
    const out = await service.reach([A]);
    expect(out.accounts.map(row => row.login)).toEqual(['anna', 'u1', 'u2', 'u3', 'u4']);
    expect(out.notAsked).toBe(2);
  });

  it('no account connected: an empty list, nothing asked', async () => {
    const { service, calls } = make([], () => answer(404));
    expect(await service.reach([A])).toEqual({ accounts: [], notAsked: 0 });
    expect(calls).toEqual([]);
  });

  it('asks only the repositories it was handed (never lists an account’s repositories)', async () => {
    const { service, calls } = make([account('a1', 'anna')], () => answer(404));
    await service.reach([A]);
    expect(calls.map(call => call.path)).toEqual(['/repos/anna/shop']);
  });
});
